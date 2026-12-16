"""Stock photo search for screens (no key needed): Unsplash when UNSPLASH_ACCESS_KEY is set,
otherwise Openverse (CC-licensed, mostly Flickr) and Wikimedia Commons in parallel.
Results are cached per query; a slow or failing source is skipped.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import unicodedata
import urllib.parse
import urllib.request
from typing import Any

logger = logging.getLogger("designer_agent.images")

USER_AGENT = "platform-designer/1.0 (internal UI design tool)"
TIMEOUT = 12
MEDIA_SEARCH_BUDGET_SECONDS = 6
UNSPLASH_TRACKING_BUDGET_SECONDS = 1
MEDIA_RESOLUTION_BUDGET_SECONDS = MEDIA_SEARCH_BUDGET_SECONDS + UNSPLASH_TRACKING_BUDGET_SECONDS + 0.25
MEDIA_RESULT_CACHE_SECONDS = 30
MAX_IMAGE_QUERY_VARIANTS = 3
_cache: dict[tuple[str, str], list[dict[str, Any]]] = {}
_cache_expiry: dict[tuple[str, str], float] = {}
_inflight: dict[tuple[str, str], asyncio.Task[list[dict[str, Any]]]] = {}
_GENERIC_SEARCH_TERMS = {
    "a", "an", "and", "art", "background", "banner", "by", "for", "from", "in", "image", "of", "on",
    "photo", "photograph", "picture", "the", "to", "with",
}
MIN_IMAGE_RELEVANCE = 0.35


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


def _candidate_relevance(candidate: dict[str, Any], slot: dict[str, Any]) -> float | None:
    """Score provider results against the slot's structured intent and metadata.

    A None score means the provider returned no usable descriptive metadata; in
    that case its own result order remains the best available signal.
    """
    metadata = " ".join(str(candidate.get(field) or "") for field in ("title", "description", "tags", "search_text"))
    candidate_terms = _search_terms(metadata)
    if not candidate_terms:
        return 0.0 if slot.get("subject_terms") else None

    required_subjects = [
        _search_terms(str(subject)) for subject in slot.get("subject_terms", []) if str(subject).strip()
    ]
    required_subjects = [terms for terms in required_subjects if terms]
    if required_subjects and not any(candidate_terms & terms for terms in required_subjects):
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
    relevance = sum(
        weight * len(terms & candidate_terms) / len(terms)
        for _, weight, terms in available_fields
    ) / total_field_weight
    if required_subjects:
        relevance = max(relevance, 0.5)
    return relevance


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
    """Create concise fallback searches only from the declared media intent."""
    query = " ".join(str(slot.get("query") or "").split())
    if not query:
        return []

    terms = list(dict.fromkeys(re.findall(r"[a-z0-9]+", unicodedata.normalize("NFKD", query.casefold())
                                         .encode("ascii", "ignore").decode("ascii"))))
    terms = [term for term in terms if len(term) > 2 and term not in _GENERIC_SEARCH_TERMS]
    variants = [query]
    if len(terms) > 3:
        variants.append(" ".join(terms[:3]))
        tail = " ".join(terms[-3:])
        if tail not in variants:
            variants.append(tail)
    return list(dict.fromkeys(value for value in variants if value))[:MAX_IMAGE_QUERY_VARIANTS]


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
    params = {"q": query, "page_size": 8, "license_type": "commercial", "mature": "false"}
    ratio = {"landscape": "wide", "portrait": "tall", "squarish": "square"}.get(orientation)
    if ratio:
        params["aspect_ratio"] = ratio
    data = _get("https://api.openverse.org/v1/images/?" + urllib.parse.urlencode(params))
    return [{"url": r["url"], "width": r.get("width"), "height": r.get("height"), "title": r.get("title") or "",
             "description": r.get("description") or "", "tags": _provider_tags(r.get("tags")),
             "credit": f"{r.get('creator') or 'unknown'} / {r.get('source')} ({r.get('license')})",
             "provider": "openverse", "source_url": r.get("foreign_landing_url") or r.get("detail_url") or "",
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
        if orientation == "landscape" and w < h or orientation == "portrait" and h < w:
            continue
        out.append({"url": info["thumburl"], "width": w, "height": h,
                    "title": page.get("title", "").removeprefix("File:"),
                    "description": metadata_value("ImageDescription"),
                    "provider": "wikimedia", "source_url": info.get("descriptionurl", ""),
                    "author": metadata_value("Artist"),
                    "credit": f"{metadata_value('Artist') or 'Wikimedia Commons'} / Wikimedia Commons ({metadata_value('LicenseShortName') or 'see file page'})",
                    "license": metadata_value("LicenseShortName") or "See file page",
                    "license_url": metadata_value("LicenseUrl")})
    return out


def _track_unsplash_selection(location: str, key: str) -> None:
    if not location or not key:
        return
    req = urllib.request.Request(location, data=b"", method="POST",
                                 headers={"User-Agent": USER_AGENT, "Authorization": f"Client-ID {key}"})
    with urllib.request.urlopen(req, timeout=TIMEOUT):
        pass


async def _search_provider(provider: str, search: Any, query: str) -> list[dict[str, Any]]:
    started = time.perf_counter()
    try:
        results = await asyncio.to_thread(search)
    except Exception as error:  # noqa: BLE001 - each provider can fail independently.
        logger.warning("Image provider failed: provider=%s query=%r error=%s duration_ms=%d",
                       provider, query[:120], error, round((time.perf_counter() - started) * 1000))
        return []
    logger.info("Image provider returned: provider=%s query=%r results=%d duration_ms=%d",
                provider, query[:120], len(results), round((time.perf_counter() - started) * 1000))
    return results


async def _fetch_images(query: str, orientation: str, unsplash_key: str) -> list[dict[str, Any]]:
    if unsplash_key:
        images = await _search_provider("unsplash", lambda: _unsplash(query, orientation, unsplash_key), query)
        if images:
            return images[:10]
        fallbacks = await asyncio.gather(
            _search_provider("openverse", lambda: _openverse(query, orientation), query),
            _search_provider("wikimedia", lambda: _wikimedia(query, orientation), query),
        )
        return [item for source in fallbacks for item in source][:10]

    results = await asyncio.gather(
        _search_provider("openverse", lambda: _openverse(query, orientation), query),
        _search_provider("wikimedia", lambda: _wikimedia(query, orientation), query),
    )
    return [item for source in results for item in source][:10]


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
    cache_key = (normalized_query.lower(), f"{orientation}:{'unsplash' if unsplash_key else 'openverse'}")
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


async def resolve_media_slots(slots: list[Any], unsplash_key: str = "") -> dict[str, dict[str, Any]]:
    """Resolve only contract-declared slots, returning selected media plus attribution metadata."""
    async def resolve_one(slot: Any) -> tuple[str, dict[str, Any]] | None:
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
            candidates = await asyncio.wait_for(
                find_images(variants[0], orientation, unsplash_key),
                timeout=max(0.001, deadline - asyncio.get_running_loop().time()),
            )
            if not _has_relevant_result(_rank_candidates(candidates, values)) and len(variants) > 1:
                remaining = deadline - asyncio.get_running_loop().time()
                if remaining > 0:
                    fallback_batches = await asyncio.wait_for(
                        asyncio.gather(*(find_images(variant, orientation, unsplash_key) for variant in variants[1:])),
                        timeout=remaining,
                    )
                    candidates = [*candidates, *(item for batch in fallback_batches for item in batch)]
            deduplicated: list[dict[str, Any]] = []
            seen_urls: set[str] = set()
            for item in candidates:
                url = str(item.get("url") or "")
                if url and url not in seen_urls:
                    seen_urls.add(url)
                    deduplicated.append(item)
            candidates = deduplicated
        except TimeoutError:
            logger.warning("Image search budget exceeded: slot=%s queries=%r budget_seconds=%.2f",
                           slot_id, variants, MEDIA_SEARCH_BUDGET_SECONDS)
        except Exception as error:
            logger.warning("Could not resolve media slot: slot=%s queries=%r error=%s",
                           slot_id, variants, error)
            candidates = []
        ranked = _rank_candidates(candidates, values)
        if not _has_relevant_result(ranked):
            measured = [item["relevance"] for item in ranked if item.get("relevance") is not None]
            reason = "no-provider-results" if not candidates else "below-relevance-threshold"
            logger.info(
                "No image candidate matched: slot=%s query=%r variants=%r candidates=%d best_relevance=%s reason=%s duration_ms=%d",
                slot_id, query[:120], variants, len(candidates),
                f"{max(measured):.3f}" if measured else "unavailable", reason,
                round((time.perf_counter() - started) * 1000),
            )
            return None
        selected = ranked[0]
        if selected.get("provider") == "unsplash" and selected.get("download_location"):
            try:
                await asyncio.wait_for(
                    asyncio.to_thread(_track_unsplash_selection, selected["download_location"], unsplash_key),
                    timeout=UNSPLASH_TRACKING_BUDGET_SECONDS,
                )
            except Exception as error:
                logger.warning("Could not register Unsplash image selection for slot %s: %s", slot_id, error)
        logger.info("Image candidate selected: slot=%s provider=%s query=%r subject_terms=%r relevance=%s candidates=%d duration_ms=%d",
                    slot_id, selected.get("provider") or "unknown", query[:120],
                    values.get("subject_terms", []),
                    f"{selected['relevance']:.3f}" if selected.get("relevance") is not None else "provider-order",
                    len(candidates), round((time.perf_counter() - started) * 1000))
        return slot_id, {**selected, "alt": str(values.get("alt") or values.get("purpose") or query)}

    results = await asyncio.gather(*(resolve_one(slot) for slot in slots))
    return {item[0]: item[1] for item in results if item}


def media_slot_token(slot_id: str) -> str:
    """Stable placeholder the model may place; only backend-resolved URLs replace it."""
    safe_id = "".join(char for char in slot_id.lower() if char.isalnum() or char in "-_")
    return f"__DESIGNER_MEDIA_SLOT_{safe_id}__"


def inject_media_slots(html: str, media: dict[str, dict[str, Any]], slot_ids: list[str] | None = None) -> str:
    """Replace declared tokens with HTTPS images or a transparent pixel over the builder's CSS fallback."""
    import html as html_lib

    declared_ids = list(dict.fromkeys([*(slot_ids or []), *media.keys()]))
    for slot_id in declared_ids:
        item = media.get(slot_id) or {}
        url = str(item.get("url") or "")
        replacement = html_lib.escape(url, quote=True) if url.startswith("https://") else (
            "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="
        )
        html = html.replace(media_slot_token(slot_id), replacement)
    return html
