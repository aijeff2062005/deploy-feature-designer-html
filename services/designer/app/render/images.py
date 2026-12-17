"""Stock photo search for screens (no key needed): Unsplash when UNSPLASH_ACCESS_KEY is set,
otherwise Openverse (CC-licensed, mostly Flickr), Wikimedia Commons, and DDGS (last resort,
watermark-filtered) fallback. Results are cached per query; a slow or failing source is skipped.
"""

from __future__ import annotations

import asyncio
import html as html_lib
import json
import logging
import re
import time
import unicodedata
import urllib.parse
import urllib.request
from typing import Any
import weakref

logger = logging.getLogger("designer_agent.images")

USER_AGENT = "platform-designer/1.0 (internal UI design tool)"
TIMEOUT = 12
MEDIA_SEARCH_BUDGET_SECONDS = 10
UNSPLASH_TRACKING_BUDGET_SECONDS = 1
MEDIA_RESOLUTION_BUDGET_SECONDS = MEDIA_SEARCH_BUDGET_SECONDS + UNSPLASH_TRACKING_BUDGET_SECONDS + 0.25
MEDIA_RESULT_CACHE_SECONDS = 60
MAX_IMAGE_QUERY_VARIANTS = 4
MIN_OPENVERSE_RESULTS = 2
WIKIMEDIA_COOLDOWN_SECONDS = 60.0
UNSPLASH_COOLDOWN_SECONDS = 120.0
DDGS_MAX_CONCURRENCY = 2
DDGS_TIMEOUT_SECONDS = 4.0
DDGS_COOLDOWN_SECONDS = 90.0
DDGS_MAX_RESULTS = 10
MAX_FALLBACK_VARIANTS_WITH_UNSPLASH = 2
_cache: dict[tuple[str, str], list[dict[str, Any]]] = {}
_cache_expiry: dict[tuple[str, str], float] = {}
_inflight: dict[tuple[str, str], asyncio.Task[list[dict[str, Any]]]] = {}
_GENERIC_SEARCH_TERMS = {
    "a", "an", "and", "art", "background", "banner", "by", "for", "from", "in", "image", "of", "on",
    "photo", "photograph", "picture", "the", "to", "with",
}
MIN_IMAGE_RELEVANCE = 0.35
EXACT_SUBJECT_MIN_RELEVANCE = 0.65
PARTIAL_SUBJECT_MIN_RELEVANCE = 0.45
SOFT_SUBJECT_MIN_RELEVANCE = 0.38
TITLE_SUBJECT_BOOST_EXACT = 0.10
TITLE_SUBJECT_BOOST_PARTIAL = 0.05
PREFERRED_SOURCE_BONUS = 0.06
JUNK_TITLE_PENALTY = 0.08
_SUBJECT_MODIFIER_STOPWORDS = frozenset({
    "aesthetic", "authentic", "beautiful", "bowl", "clean", "closeup", "cozy", "culinary",
    "delicious", "detail", "editorial", "fresh", "genz", "gourmet", "hero", "luxury",
    "minimal", "minimalist", "modern", "natural", "organic", "plate", "platter", "premium",
    "rustic", "shot", "style", "styled", "stylish", "table", "tasty", "tray", "trendy",
    "vibrant", "view", "warm",
})
_NEGATIVE_ARTIFACT_TERMS = frozenset({
    "cartoon", "ceramic", "clipart", "diagram", "drawing", "figurine", "flyer", "icon",
    "illustration", "logo", "painting", "porcelain", "poster", "pottery", "receipt",
    "screenshot", "sculpture", "sketch", "statue", "vector", "watercolor",
})
_PREFERRED_SOURCES = frozenset({"unsplash", "stocksnap", "wordpress"})
_METADATA_FIELD_WEIGHTS = (("title", 0.55), ("tags", 0.25), ("description", 0.20))
_JUNK_TITLE_RE = re.compile(
    r"^(?:(?:dsc|img|pxl|mvimg|photo|pic|image|capture)[_\-\s]?\d+|[\da-f_\-]{1,6}|[a-z]\d{1,3})$",
    re.I,
)
WIKIMEDIA_MAX_CONCURRENCY = 2
MIN_IMAGE_WIDTH = 320
MIN_IMAGE_HEIGHT = 240
MAX_EXTREME_ASPECT_RATIO = 3.2
SQUARISH_MIN_RATIO = 0.75
SQUARISH_MAX_RATIO = 1.35
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_WATERMARK_DOMAINS = frozenset({
    "shutterstock.com", "gettyimages.com", "istockphoto.com", "alamy.com",
    "depositphotos.com", "dreamstime.com", "123rf.com", "vecteezy.com",
    "stock.adobe.com", "bigstockphoto.com", "canstockphoto.com", "pond5.com",
    "agefotostock.com", "storyblocks.com", "pngtree.com", "lovepik.com",
    "pikbest.com", "freepik.com", "envato.com", "elements.envato.com",
    "dissolve.com", "superstock.com", "megapixl.com", "clipartkey.com",
    "pngwing.com", "cleanpng.com", "nicepng.com", "kindpng.com",
})
_WATERMARK_TEXT_RE = re.compile(
    r"\b(?:watermark(?:ed)?|shutterstock|getty\s*images|istockphoto|alamy|depositphotos|dreamstime|123rf)\b",
    re.I,
)
_wikimedia_cooldown_until: float = 0.0
_unsplash_cooldown_until: float = 0.0
_ddgs_cooldown_until: float = 0.0
_wikimedia_semaphores: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    weakref.WeakKeyDictionary()
)
_ddgs_semaphores: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    weakref.WeakKeyDictionary()
)


def _wikimedia_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    sem = _wikimedia_semaphores.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(WIKIMEDIA_MAX_CONCURRENCY)
        _wikimedia_semaphores[loop] = sem
    return sem


def _ddgs_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    sem = _ddgs_semaphores.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(DDGS_MAX_CONCURRENCY)
        _ddgs_semaphores[loop] = sem
    return sem


def _is_watermarked_candidate(url: str, source_url: str = "", title: str = "") -> bool:
    """Reject URLs or titles matching watermarked stock agencies or watermark markers."""
    for candidate_url in (url, source_url):
        if not candidate_url:
            continue
        host = (urllib.parse.urlsplit(candidate_url).hostname or "").lower().removeprefix("www.")
        if host and any(host == domain or host.endswith(f".{domain}") for domain in _WATERMARK_DOMAINS):
            return True
    return bool(_WATERMARK_TEXT_RE.search(url) or _WATERMARK_TEXT_RE.search(title))


def _clean_metadata_text(value: Any) -> str:
    """Strip HTML tags and unescape entities in provider metadata."""
    text = _HTML_TAG_RE.sub(" ", str(value or ""))
    return " ".join(html_lib.unescape(text).split())


def _candidate_dimensions_ok(candidate: dict[str, Any], orientation: str) -> bool:
    """Validate minimum resolution, aspect ratio bounds, and declared orientation."""
    width = candidate.get("width")
    height = candidate.get("height")
    if not width or not height:
        return True
    if width < MIN_IMAGE_WIDTH or height < MIN_IMAGE_HEIGHT:
        return False
    ratio = width / height
    if ratio > MAX_EXTREME_ASPECT_RATIO or ratio < 1 / MAX_EXTREME_ASPECT_RATIO:
        return False
    if orientation == "landscape" and width < height:
        return False
    if orientation == "portrait" and height < width:
        return False
    if orientation == "squarish" and not (SQUARISH_MIN_RATIO <= ratio <= SQUARISH_MAX_RATIO):
        return False
    return True


def _get(url: str, headers: dict[str, str] | None = None) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as response:
        return json.load(response)


def _provider_tags(value: Any) -> str:
    """Normalize provider-specific tag payloads without assuming one API shape."""
    if not isinstance(value, list):
        return ""
    tags = []
    for item in value:
        if isinstance(item, str):
            tags.append(item)
        elif isinstance(item, dict):
            tags.extend(str(item[key]) for key in ("title", "name", "label") if item.get(key))
    return " ".join(tags)


def _search_terms(value: str) -> set[str]:
    normalized = unicodedata.normalize("NFKD", value.casefold())
    normalized = "".join(char for char in normalized if not unicodedata.combining(char))
    terms = set(re.findall(r"[a-z0-9]+", normalized))
    # Normalize simple plurals so provider metadata and concise queries can match.
    return {
        term[:-1] if len(term) > 4 and term.endswith("s") and not term.endswith("ss") else term
        for term in terms
        if len(term) > 2 and term not in _GENERIC_SEARCH_TERMS
    }


def _normalize_subject_terms(subject: str) -> set[str]:
    """Strip modifier/container stopwords so core nouns lead, keeping non-empty fallback."""
    terms = _search_terms(subject)
    core = terms - _SUBJECT_MODIFIER_STOPWORDS
    return core if core else terms


def _is_junk_title(title: str) -> bool:
    cleaned = title.strip()
    return bool(cleaned and _JUNK_TITLE_RE.match(cleaned))


def _candidate_relevance(candidate: dict[str, Any], slot: dict[str, Any]) -> float | None:
    """Score provider results against the slot's structured intent and weighted metadata.

    A None score means the provider returned no usable descriptive metadata; in
    that case its own result order remains the best available signal.
    """
    cleaned_title = _clean_metadata_text(candidate.get("title"))
    cleaned_tags = _clean_metadata_text(candidate.get("tags"))
    cleaned_desc = " ".join(
        part for part in (
            _clean_metadata_text(candidate.get("description")),
            _clean_metadata_text(candidate.get("search_text")),
        ) if part
    )
    terms_by_field = {
        "title": _search_terms(cleaned_title),
        "tags": _search_terms(cleaned_tags),
        "description": _search_terms(cleaned_desc),
    }
    candidate_terms = set().union(*terms_by_field.values())
    if not candidate_terms:
        return 0.0 if slot.get("subject_terms") else None

    slot_intent_terms = (
        _search_terms(str(slot.get("query") or ""))
        | _search_terms(str(slot.get("purpose") or ""))
        | _search_terms(str(slot.get("alt") or ""))
    )
    raw_subjects = [str(subject) for subject in slot.get("subject_terms", []) if str(subject).strip()]
    for subject in raw_subjects:
        slot_intent_terms |= _search_terms(subject)
    if (candidate_terms & _NEGATIVE_ARTIFACT_TERMS) - slot_intent_terms:
        return 0.0

    required_subjects = [_normalize_subject_terms(subject) for subject in raw_subjects]
    required_subjects = [terms for terms in required_subjects if terms]
    exact_match = bool(required_subjects and any(terms.issubset(candidate_terms) for terms in required_subjects))
    partial_match = bool(
        required_subjects and any(len(terms) >= 3 and len(terms & candidate_terms) >= 2 for terms in required_subjects)
    )
    all_subject_terms = set().union(*required_subjects) if required_subjects else set()
    query_core_terms = _normalize_subject_terms(str(slot.get("query") or ""))
    soft_subject_match = bool(
        required_subjects
        and not exact_match
        and not partial_match
        and bool(all_subject_terms & candidate_terms)
        and len((all_subject_terms | query_core_terms) & candidate_terms) >= 2
    )
    if required_subjects and not exact_match and not partial_match and not soft_subject_match:
        return 0.0

    field_weights = (("query", 0.65), ("purpose", 0.15), ("alt", 0.05))
    available_fields = [
        (field, weight, _search_terms(str(slot.get(field) or "")))
        for field, weight in field_weights
    ]
    available_fields = [(field, weight, terms) for field, weight, terms in available_fields if terms]
    if not available_fields:
        return 0.0

    total_field_weight = sum(weight for _, weight, _ in available_fields)
    overall_overlap = sum(
        weight * len(terms & candidate_terms) / len(terms)
        for _, weight, terms in available_fields
    ) / total_field_weight

    focus_terms = _search_terms(str(slot.get("query") or ""))
    if not focus_terms and required_subjects:
        focus_terms = set().union(*required_subjects)
    metadata_field_terms = [
        (weight, terms_by_field[field])
        for field, weight in _METADATA_FIELD_WEIGHTS
        if terms_by_field[field]
    ]
    if focus_terms and metadata_field_terms:
        meta_weight = sum(weight for weight, _ in metadata_field_terms)
        field_weighted_overlap = sum(
            weight * len(focus_terms & terms) / len(focus_terms)
            for weight, terms in metadata_field_terms
        ) / meta_weight
        relevance = 0.60 * overall_overlap + 0.40 * field_weighted_overlap
    else:
        relevance = overall_overlap

    title_terms = terms_by_field["title"]
    title_subject_ratio = (
        max(len(terms & title_terms) / len(terms) for terms in required_subjects)
        if required_subjects and title_terms
        else 0.0
    )
    if exact_match:
        relevance = max(
            relevance,
            EXACT_SUBJECT_MIN_RELEVANCE + TITLE_SUBJECT_BOOST_EXACT * title_subject_ratio,
        )
    elif partial_match:
        relevance = max(
            relevance,
            PARTIAL_SUBJECT_MIN_RELEVANCE + TITLE_SUBJECT_BOOST_PARTIAL * title_subject_ratio,
        )
    elif soft_subject_match:
        relevance = max(relevance, SOFT_SUBJECT_MIN_RELEVANCE)

    source = str(candidate.get("source") or candidate.get("provider") or "").strip().lower()
    if source in _PREFERRED_SOURCES:
        relevance += PREFERRED_SOURCE_BONUS
    if _is_junk_title(cleaned_title):
        relevance = max(0.0, relevance - JUNK_TITLE_PENALTY)
    return min(1.0, relevance)


def _rank_candidates(candidates: list[dict[str, Any]], slot: dict[str, Any]) -> list[dict[str, Any]]:
    scored = []
    for index, candidate in enumerate(candidates):
        relevance = _candidate_relevance(candidate, slot)
        scored.append((candidate, relevance, index))
    # Stable provider ordering is a tie-breaker only; semantic metadata leads.
    scored.sort(key=lambda row: (row[1] if row[1] is not None else -1.0, -row[2]), reverse=True)
    return [{**candidate, "relevance": relevance} for candidate, relevance, _ in scored]


def _has_relevant_result(candidates: list[dict[str, Any]]) -> bool:
    measured = [item["relevance"] for item in candidates if item.get("relevance") is not None]
    if not measured:
        return bool(candidates)
    return max(measured) >= MIN_IMAGE_RELEVANCE


def _query_variants(slot: dict[str, Any]) -> list[str]:
    """Create concise fallback searches from the declared query and subject_terms."""
    query = " ".join(str(slot.get("query") or "").split())
    if not query:
        return []

    terms = list(dict.fromkeys(re.findall(r"[a-z0-9]+", unicodedata.normalize("NFKD", query.casefold())
                                         .encode("ascii", "ignore").decode("ascii"))))
    terms = [term for term in terms if len(term) > 2 and term not in _GENERIC_SEARCH_TERMS]
    normalized_subjects = [
        " ".join(str(subject or "").split())
        for subject in (slot.get("subject_terms") or [])
        if str(subject or "").strip()
    ]
    variants = [query]
    if len(terms) > 3:
        variants.append(" ".join(terms[:3]))
        variants.append(" ".join(terms[-3:]))
        variants.extend(normalized_subjects)
    elif len(terms) == 3:
        variants.append(" ".join(terms[-2:]))
        variants.extend(normalized_subjects)
        variants.append(" ".join(terms[:2]))
    else:
        variants.extend(normalized_subjects)
        if not normalized_subjects and len(terms) == 2:
            variants.append(terms[-1])

    deduped: list[str] = []
    seen: set[str] = set()
    for value in variants:
        key = value.casefold()
        if value and key not in seen:
            seen.add(key)
            deduped.append(value)
    return deduped[:MAX_IMAGE_QUERY_VARIANTS]


def _unsplash(query: str, orientation: str, key: str) -> list[dict[str, Any]]:
    params = {"query": query, "per_page": 8, "content_filter": "high"}
    if orientation in {"landscape", "portrait", "squarish"}:
        params["orientation"] = orientation
    data = _get("https://api.unsplash.com/search/photos?" + urllib.parse.urlencode(params),
                {"Authorization": f"Client-ID {key}"})
    return [{"url": r["urls"]["regular"], "width": r["width"], "height": r["height"],
             "title": r.get("alt_description") or "", "description": r.get("description") or "",
             "tags": _provider_tags(r.get("tags")), "credit": f"{r['user']['name']} / Unsplash",
             "provider": "unsplash", "source_url": r.get("links", {}).get("html", ""),
             "author": r.get("user", {}).get("name", ""),
             "license": "Unsplash License", "download_location": r.get("links", {}).get("download_location", "")}
            for r in data.get("results", [])]


def _openverse(query: str, orientation: str) -> list[dict[str, Any]]:
    params = {
        "q": query,
        "page_size": 8,
        "license_type": "commercial",
        "category": "photograph",
        "mature": "false",
    }
    ratio = {"landscape": "wide", "portrait": "tall", "squarish": "square"}.get(orientation)
    if ratio:
        params["aspect_ratio"] = ratio
    data = _get("https://api.openverse.org/v1/images/?" + urllib.parse.urlencode(params))
    return [{"url": r["url"], "width": r.get("width"), "height": r.get("height"), "title": r.get("title") or "",
             "description": r.get("description") or "", "tags": _provider_tags(r.get("tags")),
             "credit": f"{r.get('creator') or 'unknown'} / {r.get('source')} ({r.get('license')})",
             "provider": "openverse", "source": str(r.get("source") or "").lower(),
             "source_url": r.get("foreign_landing_url") or r.get("detail_url") or "",
             "author": r.get("creator") or "", "license": r.get("license") or "",
             "license_url": r.get("license_url") or ""}
            for r in data.get("results", []) if str(r.get("url", "")).startswith("https://")]


def _wikimedia(query: str, orientation: str) -> list[dict[str, Any]]:
    params = {"action": "query", "generator": "search", "gsrsearch": f"filetype:bitmap {query}", "gsrnamespace": 6,
              "gsrlimit": 10, "prop": "imageinfo", "iiprop": "url|size|extmetadata", "iiurlwidth": 1280, "format": "json"}
    data = _get("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(params))
    out = []
    for page in (data.get("query") or {}).get("pages", {}).values():
        info = (page.get("imageinfo") or [{}])[0]
        metadata = info.get("extmetadata") or {}
        def metadata_value(name: str) -> str:
            value = metadata.get(name) or {}
            return str(value.get("value") or "") if isinstance(value, dict) else ""
        w, h = info.get("thumbwidth") or 0, info.get("thumbheight") or 0
        if not info.get("thumburl") or not w or not h:
            continue
        if not _candidate_dimensions_ok({"width": w, "height": h}, orientation):
            continue
        description = _clean_metadata_text(metadata_value("ImageDescription"))
        artist = _clean_metadata_text(metadata_value("Artist"))
        license_name = _clean_metadata_text(metadata_value("LicenseShortName"))
        out.append({"url": info["thumburl"], "width": w, "height": h,
                    "title": page.get("title", "").removeprefix("File:"),
                    "description": description,
                    "provider": "wikimedia", "source_url": info.get("descriptionurl", ""),
                    "author": artist,
                    "credit": f"{artist or 'Wikimedia Commons'} / Wikimedia Commons ({license_name or 'see file page'})",
                    "license": license_name or "See file page",
                    "license_url": metadata_value("LicenseUrl")})
    return out


def _ddgs(query: str, orientation: str) -> list[dict[str, Any]]:
    """Last-resort DuckDuckGo image search with safesearch, dimension checks, and watermark filtering."""
    from ddgs import DDGS

    layout = {"landscape": "Wide", "portrait": "Tall", "squarish": "Square"}.get(orientation)
    client = DDGS(timeout=int(DDGS_TIMEOUT_SECONDS))
    raw_items = client.images(
        query,
        safesearch="on",
        layout=layout,
        max_results=DDGS_MAX_RESULTS,
    )
    out: list[dict[str, Any]] = []
    for r in raw_items or []:
        url = str(r.get("image") or "").strip()
        if not url.startswith("https://"):
            continue
        source_url = str(r.get("url") or "").strip()
        title = str(r.get("title") or "").strip()
        if _is_watermarked_candidate(url, source_url, title):
            continue
        width = int(r.get("width") or 0)
        height = int(r.get("height") or 0)
        if not _candidate_dimensions_ok({"width": width, "height": height}, orientation):
            continue
        source_name = str(r.get("source") or "").strip()
        out.append({
            "url": url,
            "width": width,
            "height": height,
            "title": title,
            "description": title,
            "tags": "",
            "credit": f"{source_name or 'Web'} / DDGS",
            "provider": "ddgs",
            "source_url": source_url,
            "author": source_name,
            "license": "Web Search (Preview Only)",
        })
    return out


def _track_unsplash_selection(location: str, key: str) -> None:
    if not location or not key:
        return
    req = urllib.request.Request(location, method="GET",
                                 headers={"User-Agent": USER_AGENT, "Authorization": f"Client-ID {key}"})
    with urllib.request.urlopen(req, timeout=TIMEOUT):
        pass


async def _search_provider(provider: str, search: Any, query: str) -> list[dict[str, Any]]:
    global _wikimedia_cooldown_until, _unsplash_cooldown_until, _ddgs_cooldown_until
    started = time.perf_counter()
    try:
        results = await asyncio.to_thread(search)
    except Exception as error:  # noqa: BLE001 - each provider can fail independently.
        code = getattr(error, "code", None)
        msg = str(error)
        msg_lower = msg.lower()
        if provider == "wikimedia" and (code == 429 or "429" in msg):
            _wikimedia_cooldown_until = time.monotonic() + WIKIMEDIA_COOLDOWN_SECONDS
        elif provider == "unsplash" and (code in (403, 429) or "429" in msg or "403" in msg):
            _unsplash_cooldown_until = time.monotonic() + UNSPLASH_COOLDOWN_SECONDS
        elif provider == "ddgs" and (
            code in (403, 429)
            or "429" in msg
            or "403" in msg
            or "ratelimit" in msg_lower
            or "timeout" in msg_lower
        ):
            _ddgs_cooldown_until = time.monotonic() + DDGS_COOLDOWN_SECONDS
        logger.warning("Image provider failed: provider=%s query=%r error=%s duration_ms=%d",
                       provider, query[:120], error, round((time.perf_counter() - started) * 1000))
        return []
    logger.info("Image provider returned: provider=%s query=%r results=%d duration_ms=%d",
                provider, query[:120], len(results), round((time.perf_counter() - started) * 1000))
    return results


async def _search_ddgs(query: str, orientation: str) -> list[dict[str, Any]]:
    global _ddgs_cooldown_until
    if time.monotonic() < _ddgs_cooldown_until:
        logger.debug("Skipping DDGS during cooldown: query=%r", query[:120])
        return []
    async with _ddgs_semaphore():
        try:
            return await asyncio.wait_for(
                _search_provider("ddgs", lambda: _ddgs(query, orientation), query),
                timeout=DDGS_TIMEOUT_SECONDS + 0.5,
            )
        except TimeoutError:
            _ddgs_cooldown_until = time.monotonic() + DDGS_COOLDOWN_SECONDS
            logger.warning("DDGS search timed out after %.1fs: query=%r", DDGS_TIMEOUT_SECONDS, query[:120])
            return []


async def _search_open_providers(query: str, orientation: str) -> list[dict[str, Any]]:
    openverse_results = await _search_provider("openverse", lambda: _openverse(query, orientation), query)
    if len(openverse_results) >= MIN_OPENVERSE_RESULTS:
        return openverse_results[:10]
    wiki_results: list[dict[str, Any]] = []
    if time.monotonic() < _wikimedia_cooldown_until:
        logger.debug("Skipping Wikimedia during 429 cooldown: query=%r", query[:120])
    else:
        async with _wikimedia_semaphore():
            wiki_results = await _search_provider("wikimedia", lambda: _wikimedia(query, orientation), query)
    combined = [*openverse_results, *wiki_results]
    if combined:
        return combined[:10]
    ddgs_results = await _search_ddgs(query, orientation)
    return ddgs_results[:10]


async def _fetch_images(query: str, orientation: str, unsplash_key: str) -> list[dict[str, Any]]:
    if unsplash_key and time.monotonic() >= _unsplash_cooldown_until:
        images = await _search_provider("unsplash", lambda: _unsplash(query, orientation, unsplash_key), query)
        if images:
            return images[:10]
    return await _search_open_providers(query, orientation)


async def _load_and_cache(cache_key: tuple[str, str], query: str, orientation: str,
                          unsplash_key: str) -> list[dict[str, Any]]:
    images = await _fetch_images(query, orientation, unsplash_key)
    _cache[cache_key] = images
    if not images:
        _cache_expiry[cache_key] = asyncio.get_running_loop().time() + MEDIA_RESULT_CACHE_SECONDS
    else:
        _cache_expiry.pop(cache_key, None)
    return images


async def find_images(query: str, orientation: str = "landscape", unsplash_key: str = "") -> list[dict[str, Any]]:
    normalized_query = query.strip()
    unsplash_active = bool(unsplash_key and time.monotonic() >= _unsplash_cooldown_until)
    cache_key = (normalized_query.lower(), f"{orientation}:{'unsplash' if unsplash_active else 'openverse'}")
    expiry = _cache_expiry.get(cache_key)
    if cache_key in _cache and (expiry is None or expiry > asyncio.get_running_loop().time()):
        logger.debug("Image query cache hit: query=%r results=%d", normalized_query[:120], len(_cache[cache_key]))
        return _cache[cache_key]
    if expiry is not None:
        _cache.pop(cache_key, None)
        _cache_expiry.pop(cache_key, None)

    task = _inflight.get(cache_key)
    if task is None:
        task = asyncio.create_task(_load_and_cache(cache_key, normalized_query, orientation, unsplash_key))
        _inflight[cache_key] = task

        def clear_inflight(done: asyncio.Task[list[dict[str, Any]]]) -> None:
            if _inflight.get(cache_key) is done:
                _inflight.pop(cache_key, None)

        task.add_done_callback(clear_inflight)
    return await asyncio.shield(task)


def _filter_slot_candidates(
    items: list[dict[str, Any]],
    orientation: str,
    blocked_urls: set[str],
) -> list[dict[str, Any]]:
    deduplicated: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for item in items:
        url = str(item.get("url") or "")
        if not url or url in seen_urls or url in blocked_urls:
            continue
        if not _candidate_dimensions_ok(item, orientation):
            continue
        seen_urls.add(url)
        deduplicated.append(item)
    return deduplicated


async def _fetch_slot_candidates(
    slot: Any,
    unsplash_key: str,
    blocked_urls: set[str],
) -> tuple[str, dict[str, Any], str, list[str], list[dict[str, Any]], float] | None:
    values = slot.model_dump(mode="json") if hasattr(slot, "model_dump") else dict(slot)
    slot_id = str(values.get("id") or "").strip()
    query = str(values.get("query") or "").strip()
    if not slot_id or not query:
        logger.info("Media slot skipped: id=%r reason=%s", slot_id or "(missing)",
                    "missing-query" if slot_id else "missing-id")
        return None
    orientation = str(values.get("orientation") or "landscape")
    variants = _query_variants(values)
    started = time.perf_counter()
    candidates: list[dict[str, Any]] = []

    try:
        deadline = asyncio.get_running_loop().time() + MEDIA_SEARCH_BUDGET_SECONDS
        raw_candidates = await asyncio.wait_for(
            find_images(variants[0], orientation, unsplash_key),
            timeout=max(0.001, deadline - asyncio.get_running_loop().time()),
        )
        candidates = _filter_slot_candidates(raw_candidates, orientation, blocked_urls)
        if not _has_relevant_result(_rank_candidates(candidates, values)) and len(variants) > 1:
            fallback_variants = (
                variants[1 : 1 + MAX_FALLBACK_VARIANTS_WITH_UNSPLASH]
                if unsplash_key
                else variants[1:]
            )
            for variant in fallback_variants:
                remaining = deadline - asyncio.get_running_loop().time()
                if remaining <= 0:
                    break
                batch = await asyncio.wait_for(
                    find_images(variant, orientation, unsplash_key),
                    timeout=remaining,
                )
                candidates = _filter_slot_candidates(
                    [*candidates, *batch],
                    orientation,
                    blocked_urls,
                )
                if _has_relevant_result(_rank_candidates(candidates, values)):
                    break
    except TimeoutError:
        logger.warning("Image search budget exceeded: slot=%s queries=%r budget_seconds=%.2f",
                       slot_id, variants, MEDIA_SEARCH_BUDGET_SECONDS)
    except Exception as error:
        logger.warning("Could not resolve media slot: slot=%s queries=%r error=%s",
                       slot_id, variants, error)
        candidates = []
    return slot_id, values, orientation, variants, candidates, started


def _select_relevant_candidate(
    ranked: list[dict[str, Any]],
    used_urls: set[str],
    prefer_unused_global: set[str] | None = None,
) -> dict[str, Any] | None:
    relevant = [
        item for item in ranked
        if item.get("relevance") is None or item["relevance"] >= MIN_IMAGE_RELEVANCE
    ]
    if not relevant:
        return None
    if prefer_unused_global is not None:
        fresh_global = next(
            (
                item for item in relevant
                if str(item.get("url") or "") not in used_urls
                and str(item.get("url") or "") not in prefer_unused_global
            ),
            None,
        )
        if fresh_global is not None:
            return fresh_global
    return next((item for item in relevant if str(item.get("url") or "") not in used_urls), relevant[0])


def _log_no_match(slot_id: str, query: str, variants: list[str], candidates: list[dict[str, Any]],
                  ranked: list[dict[str, Any]], started: float) -> None:
    measured = [item["relevance"] for item in ranked if item.get("relevance") is not None]
    reason = "no-provider-results" if not candidates else "below-relevance-threshold"
    logger.info(
        "No image candidate matched: slot=%s query=%r variants=%r candidates=%d best_relevance=%s reason=%s duration_ms=%d",
        slot_id, query[:120], variants, len(candidates),
        f"{max(measured):.3f}" if measured else "unavailable", reason,
        round((time.perf_counter() - started) * 1000),
    )


async def _track_unsplash_selections(tracking_targets: list[tuple[str, str]], unsplash_key: str) -> None:
    if not tracking_targets or not unsplash_key:
        return

    async def track_one(slot_id: str, location: str) -> None:
        try:
            await asyncio.wait_for(
                asyncio.to_thread(_track_unsplash_selection, location, unsplash_key),
                timeout=UNSPLASH_TRACKING_BUDGET_SECONDS,
            )
        except Exception as error:
            logger.warning("Could not register Unsplash image selection for slot %s: %s", slot_id, error)

    await asyncio.gather(*(track_one(slot_id, location) for slot_id, location in tracking_targets))


def _slot_dict(slot: Any) -> dict[str, Any]:
    return slot.model_dump(mode="json") if hasattr(slot, "model_dump") else dict(slot)


def _entry_terms(entry: dict[str, Any]) -> set[str]:
    terms = (
        _search_terms(_clean_metadata_text(entry.get("title")))
        | _search_terms(_clean_metadata_text(entry.get("description")))
        | _search_terms(_clean_metadata_text(entry.get("tags")))
        | _search_terms(_clean_metadata_text(entry.get("alt")))
    )
    for subject in entry.get("subject_terms") or []:
        if str(subject or "").strip():
            terms |= _normalize_subject_terms(str(subject)) | _search_terms(str(subject))
    return terms


def match_project_media(
    slot: dict[str, Any],
    registry: list[dict[str, Any]],
    *,
    blocked_urls: set[str] | None = None,
    used_urls: set[str] | None = None,
) -> dict[str, Any] | None:
    """Match a declared media slot against persisted project media before calling external providers."""
    if not registry:
        return None
    values = _slot_dict(slot)
    slot_id = str(values.get("id") or "").strip()
    blocked = blocked_urls or set()
    used = used_urls or set()
    raw_subjects = [str(s) for s in (values.get("subject_terms") or []) if str(s).strip()]
    required_subjects = [terms for terms in (_normalize_subject_terms(s) for s in raw_subjects) if terms]
    alt_text = str(values.get("alt") or values.get("purpose") or values.get("query") or "")

    valid_entries = [
        entry for entry in registry
        if str(entry.get("url") or "").startswith("https://")
        and str(entry.get("url") or "") not in blocked
        and str(entry.get("url") or "") not in used
    ]
    if not valid_entries:
        return None

    # Tier 1: Exact slot_id match (require subject alignment when subject_terms are present).
    if slot_id:
        for entry in valid_entries:
            if entry.get("slot_id") != slot_id:
                continue
            if required_subjects:
                entry_terms = _entry_terms(entry)
                if not any(terms.issubset(entry_terms) for terms in required_subjects):
                    continue
            return {
                **entry,
                "alt": alt_text or str(entry.get("alt") or ""),
                "reused_from_registry": True,
            }

    # Tier 2: Semantic match across different slot_ids / features via normalized subject_terms.
    if not required_subjects:
        return None
    slot_query_terms = _search_terms(str(values.get("query") or "")) | _search_terms(str(values.get("alt") or ""))
    slot_orientation = str(values.get("orientation") or "landscape")
    scored: list[tuple[tuple[float, int], dict[str, Any]]] = []
    for entry in valid_entries:
        entry_terms = _entry_terms(entry)
        if not any(terms.issubset(entry_terms) for terms in required_subjects):
            continue
        overlap = (
            len(slot_query_terms & entry_terms) / len(slot_query_terms)
            if slot_query_terms else 0.0
        )
        same_orientation = 1 if str(entry.get("orientation") or "") == slot_orientation else 0
        scored.append(((overlap, same_orientation), entry))

    if not scored:
        return None
    scored.sort(key=lambda row: row[0], reverse=True)
    best = scored[0][1]
    return {
        **best,
        "alt": alt_text or str(best.get("alt") or ""),
        "reused_from_registry": True,
    }


def _registry_record_from_selected(slot_values: dict[str, Any], selected: dict[str, Any]) -> dict[str, Any]:
    return {
        "slot_id": str(slot_values.get("id") or "").strip(),
        "url": str(selected.get("url") or ""),
        "title": str(selected.get("title") or ""),
        "description": str(selected.get("description") or ""),
        "tags": str(selected.get("tags") or ""),
        "alt": str(selected.get("alt") or slot_values.get("alt") or slot_values.get("purpose") or ""),
        "subject_terms": [str(s) for s in (slot_values.get("subject_terms") or []) if str(s).strip()],
        "provider": str(selected.get("provider") or ""),
        "source": str(selected.get("source") or ""),
        "credit": str(selected.get("credit") or ""),
        "source_url": str(selected.get("source_url") or ""),
        "author": str(selected.get("author") or ""),
        "license": str(selected.get("license") or ""),
        "license_url": str(selected.get("license_url") or ""),
        "width": selected.get("width"),
        "height": selected.get("height"),
        "orientation": str(slot_values.get("orientation") or "landscape"),
    }


async def resolve_media_slots(
    slots: list[Any],
    unsplash_key: str = "",
    *,
    excluded_urls: dict[str, set[str]] | None = None,
    extra_candidates_by_slot: dict[str, list[dict[str, Any]]] | None = None,
    project_media: list[dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    """Resolve only contract-declared slots, returning selected media plus attribution metadata."""
    selected_by_slot: dict[str, dict[str, Any]] = {}
    used_urls: set[str] = set()
    unmatched_slots: list[dict[str, Any]] = []

    for slot in slots:
        values = _slot_dict(slot)
        slot_id = str(values.get("id") or "").strip()
        if project_media and slot_id:
            blocked = (excluded_urls or {}).get(slot_id, set())
            reused = match_project_media(values, project_media, blocked_urls=blocked, used_urls=used_urls)
            if reused:
                used_urls.add(str(reused["url"]))
                selected_by_slot[slot_id] = reused
                logger.info("Image candidate reused from project registry: slot=%s url=%s",
                            slot_id, str(reused["url"])[:120])
                continue
        unmatched_slots.append(values)

    async def resolve_one(slot: dict[str, Any]) -> tuple[str, dict[str, Any], list[dict[str, Any]], int, float] | None:
        slot_id = str(slot.get("id") or "").strip()
        blocked_urls = (excluded_urls or {}).get(slot_id, set())
        fetched = await _fetch_slot_candidates(slot, unsplash_key, blocked_urls)
        if not fetched:
            return None
        slot_id, values, orientation, variants, candidates, started = fetched
        ranked = _rank_candidates(candidates, values)
        if not _has_relevant_result(ranked) and extra_candidates_by_slot:
            pool_items = extra_candidates_by_slot.get(slot_id, [])
            if pool_items:
                candidates = _filter_slot_candidates([*candidates, *pool_items], orientation, blocked_urls)
                ranked = _rank_candidates(candidates, values)
        if not _has_relevant_result(ranked):
            _log_no_match(slot_id, str(values.get("query") or "").strip(), variants, candidates, ranked, started)
            return None
        return slot_id, values, ranked, len(candidates), started

    slot_results = await asyncio.gather(*(resolve_one(slot) for slot in unmatched_slots))
    tracking_targets: list[tuple[str, str]] = []

    for entry in slot_results:
        if not entry:
            continue
        slot_id, values, ranked, candidate_count, started = entry
        selected = _select_relevant_candidate(ranked, used_urls)
        if not selected:
            continue
        selected_url = str(selected.get("url") or "")
        if selected_url:
            used_urls.add(selected_url)
        if selected.get("provider") == "unsplash" and selected.get("download_location"):
            tracking_targets.append((slot_id, selected["download_location"]))
        query = str(values.get("query") or "").strip()
        logger.info("Image candidate selected: slot=%s provider=%s query=%r subject_terms=%r relevance=%s candidates=%d duration_ms=%d",
                    slot_id, selected.get("provider") or "unknown", query[:120],
                    values.get("subject_terms", []),
                    f"{selected['relevance']:.3f}" if selected.get("relevance") is not None else "provider-order",
                    candidate_count, round((time.perf_counter() - started) * 1000))
        selected_by_slot[slot_id] = {**selected, "alt": str(values.get("alt") or values.get("purpose") or query)}

    await _track_unsplash_selections(tracking_targets, unsplash_key)
    return selected_by_slot


async def resolve_shared_media_slots(
    slots_by_owner: dict[str, list[Any]],
    unsplash_key: str = "",
    *,
    excluded_urls_by_owner: dict[str, dict[str, set[str]]] | None = None,
    project_media: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, dict[str, dict[str, Any]]], dict[str, list[dict[str, Any]]]]:
    """Resolve slots across sibling owners (e.g. style previews) and share verified candidate pools by slot_id."""
    selected_by_owner: dict[str, dict[str, dict[str, Any]]] = {owner_key: {} for owner_key in slots_by_owner}
    used_urls_by_owner: dict[str, set[str]] = {owner_key: set() for owner_key in slots_by_owner}
    used_urls_across_owners: set[str] = set()
    pool_by_slot_id: dict[str, list[dict[str, Any]]] = {}
    pool_seen_urls: dict[str, set[str]] = {}
    merged_subjects_by_slot_id: dict[str, list[str]] = {}

    requests: list[tuple[str, Any, set[str]]] = []
    for owner_key, owner_slots in slots_by_owner.items():
        owner_excluded = (excluded_urls_by_owner or {}).get(owner_key, {})
        for slot in owner_slots:
            values = _slot_dict(slot)
            slot_id = str(values.get("id") or "").strip()
            blocked = owner_excluded.get(slot_id, set())
            if project_media and slot_id:
                reused = match_project_media(
                    values, project_media, blocked_urls=blocked, used_urls=used_urls_by_owner[owner_key],
                )
                if reused:
                    reused_url = str(reused["url"])
                    selected_by_owner[owner_key][slot_id] = reused
                    used_urls_by_owner[owner_key].add(reused_url)
                    used_urls_across_owners.add(reused_url)
                    if reused_url not in pool_seen_urls.setdefault(slot_id, set()):
                        pool_seen_urls[slot_id].add(reused_url)
                        pool_by_slot_id.setdefault(slot_id, []).append(reused)
                    continue
            requests.append((owner_key, slot, blocked))

    fetched_list = await asyncio.gather(*(
        _fetch_slot_candidates(slot, unsplash_key, blocked_urls)
        for _, slot, blocked_urls in requests
    ))

    for (_, _, _), fetched in zip(requests, fetched_list):
        if not fetched:
            continue
        slot_id, values, _, _, candidates, _ = fetched
        seen = pool_seen_urls.setdefault(slot_id, set())
        pool = pool_by_slot_id.setdefault(slot_id, [])
        for item in candidates:
            url = str(item.get("url") or "")
            if url and url not in seen:
                seen.add(url)
                pool.append(item)
        subjects = merged_subjects_by_slot_id.setdefault(slot_id, [])
        seen_subjects = {s.casefold() for s in subjects}
        for subject in values.get("subject_terms") or []:
            cleaned = " ".join(str(subject or "").split())
            if cleaned and cleaned.casefold() not in seen_subjects:
                seen_subjects.add(cleaned.casefold())
                subjects.append(cleaned)

    tracking_targets: list[tuple[str, str]] = []
    seen_tracking: set[tuple[str, str]] = set()

    for (owner_key, _, blocked_urls), fetched in zip(requests, fetched_list):
        if not fetched:
            continue
        slot_id, values, orientation, variants, candidates, started = fetched
        ranked = _rank_candidates(candidates, values)
        candidate_count = len(candidates)
        if not _has_relevant_result(ranked):
            pool_candidates = _filter_slot_candidates(pool_by_slot_id.get(slot_id, []), orientation, blocked_urls)
            ranked = _rank_candidates(pool_candidates, values)
            if not _has_relevant_result(ranked) and merged_subjects_by_slot_id.get(slot_id):
                ranked = _rank_candidates(
                    pool_candidates,
                    {**values, "subject_terms": merged_subjects_by_slot_id[slot_id]},
                )
            candidate_count = len(pool_candidates)
        if not _has_relevant_result(ranked):
            _log_no_match(
                slot_id,
                str(values.get("query") or "").strip(),
                variants,
                pool_by_slot_id.get(slot_id, []) if not candidates else candidates,
                ranked,
                started,
            )
            continue

        selected = _select_relevant_candidate(
            ranked,
            used_urls_by_owner[owner_key],
            prefer_unused_global=used_urls_across_owners,
        )
        if not selected:
            continue
        selected_url = str(selected.get("url") or "")
        if selected_url:
            used_urls_by_owner[owner_key].add(selected_url)
            used_urls_across_owners.add(selected_url)
        download_location = selected.get("download_location")
        if selected.get("provider") == "unsplash" and download_location:
            track_key = (slot_id, str(download_location))
            if track_key not in seen_tracking:
                seen_tracking.add(track_key)
                tracking_targets.append(track_key)
        query = str(values.get("query") or "").strip()
        logger.info(
            "Image candidate selected (shared): owner=%s slot=%s provider=%s query=%r subject_terms=%r relevance=%s candidates=%d duration_ms=%d",
            owner_key, slot_id, selected.get("provider") or "unknown", query[:120],
            values.get("subject_terms", []),
            f"{selected['relevance']:.3f}" if selected.get("relevance") is not None else "provider-order",
            candidate_count, round((time.perf_counter() - started) * 1000),
        )
        selected_by_owner[owner_key][slot_id] = {
            **selected,
            "alt": str(values.get("alt") or values.get("purpose") or query),
        }

    await _track_unsplash_selections(tracking_targets, unsplash_key)
    return selected_by_owner, pool_by_slot_id


async def resolve_feature_media_slots(
    screens_slots: list[tuple[str, list[Any]]],
    unsplash_key: str = "",
    *,
    project_media: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, dict[str, dict[str, Any]]], dict[str, dict[str, Any]]]:
    """Resolve media slots across a feature's screens consistently, prioritizing the project registry."""
    working_registry = list(project_media or [])
    newly_resolved: dict[str, dict[str, Any]] = {}
    selected_by_screen: dict[str, dict[str, dict[str, Any]]] = {screen_id: {} for screen_id, _ in screens_slots}

    to_fetch: list[tuple[str, str, dict[str, Any]]] = []
    for screen_id, slots in screens_slots:
        for slot in slots:
            values = _slot_dict(slot)
            slot_id = str(values.get("id") or "").strip()
            if not slot_id or not str(values.get("query") or "").strip():
                continue
            if working_registry and match_project_media(values, working_registry):
                continue
            to_fetch.append((screen_id, slot_id, values))

    fetched_list = await asyncio.gather(*(
        _fetch_slot_candidates(values, unsplash_key, set())
        for _, _, values in to_fetch
    ))
    fetched_by_key: dict[tuple[str, str], tuple[str, dict[str, Any], str, list[str], list[dict[str, Any]], float]] = {}
    for (screen_id, slot_id, _), fetched in zip(to_fetch, fetched_list):
        if fetched:
            fetched_by_key[(screen_id, slot_id)] = fetched

    tracking_targets: list[tuple[str, str]] = []
    seen_tracking: set[tuple[str, str]] = set()

    for screen_id, slots in screens_slots:
        used_urls_in_screen: set[str] = set()
        for slot in slots:
            values = _slot_dict(slot)
            slot_id = str(values.get("id") or "").strip()
            if not slot_id:
                continue
            if working_registry:
                reused = match_project_media(values, working_registry, used_urls=used_urls_in_screen)
                if reused:
                    used_urls_in_screen.add(str(reused["url"]))
                    selected_by_screen[screen_id][slot_id] = reused
                    logger.info("Image candidate reused for screen consistency: screen=%s slot=%s url=%s",
                                screen_id, slot_id, str(reused["url"])[:120])
                    continue

            fetched = fetched_by_key.get((screen_id, slot_id))
            if not fetched:
                continue
            _, norm_values, _, variants, candidates, started = fetched
            ranked = _rank_candidates(candidates, norm_values)
            if not _has_relevant_result(ranked):
                _log_no_match(
                    slot_id,
                    str(norm_values.get("query") or "").strip(),
                    variants,
                    candidates,
                    ranked,
                    started,
                )
                continue
            selected = _select_relevant_candidate(ranked, used_urls_in_screen)
            if not selected:
                continue
            selected_url = str(selected.get("url") or "")
            if selected_url:
                used_urls_in_screen.add(selected_url)
            query = str(norm_values.get("query") or "").strip()
            enriched = {
                **selected,
                "alt": str(norm_values.get("alt") or norm_values.get("purpose") or query),
            }
            selected_by_screen[screen_id][slot_id] = enriched
            registry_entry = _registry_record_from_selected(norm_values, enriched)
            working_registry.append(registry_entry)
            newly_resolved[slot_id] = registry_entry

            download_location = selected.get("download_location")
            if selected.get("provider") == "unsplash" and download_location:
                track_key = (slot_id, str(download_location))
                if track_key not in seen_tracking:
                    seen_tracking.add(track_key)
                    tracking_targets.append(track_key)
            logger.info(
                "Image candidate selected (feature): screen=%s slot=%s provider=%s query=%r subject_terms=%r relevance=%s candidates=%d duration_ms=%d",
                screen_id, slot_id, selected.get("provider") or "unknown", query[:120],
                norm_values.get("subject_terms", []),
                f"{selected['relevance']:.3f}" if selected.get("relevance") is not None else "provider-order",
                len(candidates), round((time.perf_counter() - started) * 1000),
            )

    await _track_unsplash_selections(tracking_targets, unsplash_key)
    return selected_by_screen, newly_resolved


def media_slot_token(slot_id: str) -> str:
    """Stable placeholder the model may place; only backend-resolved URLs replace it."""
    safe_id = "".join(char for char in slot_id.lower() if char.isalnum() or char in "-_")
    return f"__DESIGNER_MEDIA_SLOT_{safe_id}__"


def inject_media_slots(html: str, media: dict[str, dict[str, Any]], slot_ids: list[str] | None = None) -> str:
    """Replace declared tokens with HTTPS images or a transparent pixel over the builder's CSS fallback."""
    declared_ids = list(dict.fromkeys([*(slot_ids or []), *media.keys()]))
    for slot_id in declared_ids:
        item = media.get(slot_id) or {}
        url = str(item.get("url") or "")
        replacement = html_lib.escape(url, quote=True) if url.startswith("https://") else (
            "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="
        )
        html = html.replace(media_slot_token(slot_id), replacement)
    return html
