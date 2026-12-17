"""Unit tests for Unsplash priority, Openverse-first fallback, rate-limit cooldowns, and early-stop fallback variants."""

from __future__ import annotations

import asyncio
import time
import urllib.error
from typing import Any

from app.render import images


def _reset_state() -> None:
    images._cache.clear()
    images._cache_expiry.clear()
    images._inflight.clear()
    images._wikimedia_cooldown_until = 0.0
    images._unsplash_cooldown_until = 0.0
    images._ddgs_cooldown_until = 0.0


def _fake_item(url: str, title: str = "Ribeye steak", provider: str = "openverse") -> dict[str, Any]:
    return {
        "url": url,
        "width": 1200,
        "height": 800,
        "title": title,
        "description": title,
        "tags": title.lower(),
        "provider": provider,
    }


def test_open_providers_skips_wikimedia_when_openverse_sufficient() -> None:
    _reset_state()
    calls: list[str] = []
    orig_openverse = images._openverse
    orig_wikimedia = images._wikimedia
    try:
        def fake_openverse(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("openverse")
            return [_fake_item("https://example.com/1.jpg"), _fake_item("https://example.com/2.jpg")]

        def fake_wikimedia(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("wikimedia")
            return [_fake_item("https://example.com/w.jpg", provider="wikimedia")]

        images._openverse = fake_openverse
        images._wikimedia = fake_wikimedia
        res = asyncio.run(images._search_open_providers("steak", "landscape"))
        assert len(res) == 2
        assert calls == ["openverse"]
    finally:
        images._openverse = orig_openverse
        images._wikimedia = orig_wikimedia
        _reset_state()


def test_open_providers_falls_back_to_wikimedia_and_respects_429_cooldown() -> None:
    _reset_state()
    calls: list[str] = []
    orig_openverse = images._openverse
    orig_wikimedia = images._wikimedia
    orig_ddgs = images._ddgs
    try:
        def fake_openverse(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("openverse")
            return []

        def fake_wikimedia_429(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("wikimedia")
            raise urllib.error.HTTPError("https://commons.wikimedia.org", 429, "Too Many Requests", {}, None)

        images._openverse = fake_openverse
        images._wikimedia = fake_wikimedia_429
        images._ddgs = lambda q, o: []

        res1 = asyncio.run(images._search_open_providers("steak", "landscape"))
        assert res1 == []
        assert calls == ["openverse", "wikimedia"]
        assert images._wikimedia_cooldown_until > time.monotonic()

        # Second call during cooldown must skip Wikimedia completely
        res2 = asyncio.run(images._search_open_providers("pasta", "landscape"))
        assert res2 == []
        assert calls == ["openverse", "wikimedia", "openverse"]
    finally:
        images._openverse = orig_openverse
        images._wikimedia = orig_wikimedia
        images._ddgs = orig_ddgs
        _reset_state()


def test_unsplash_priority_and_cooldown_fallback_to_openverse() -> None:
    _reset_state()
    calls: list[str] = []
    orig_unsplash = images._unsplash
    orig_openverse = images._openverse
    orig_wikimedia = images._wikimedia
    try:
        def fake_unsplash(query: str, orientation: str, key: str) -> list[dict[str, Any]]:
            calls.append(f"unsplash:{key}")
            if query == "ok":
                return [_fake_item("https://images.unsplash.com/ok.jpg", provider="unsplash")]
            raise urllib.error.HTTPError("https://api.unsplash.com", 403, "Rate Limit Exceeded", {}, None)

        def fake_openverse(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("openverse")
            return [_fake_item("https://openverse.org/1.jpg"), _fake_item("https://openverse.org/2.jpg")]

        def fake_wikimedia(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("wikimedia")
            return []

        images._unsplash = fake_unsplash
        images._openverse = fake_openverse
        images._wikimedia = fake_wikimedia

        res_ok = asyncio.run(images._fetch_images("ok", "landscape", "demo-key"))
        assert res_ok[0]["provider"] == "unsplash"
        assert calls == ["unsplash:demo-key"]

        # Trigger 403 cooldown on Unsplash -> immediately falls back to Openverse
        res_403 = asyncio.run(images._fetch_images("fail", "landscape", "demo-key"))
        assert len(res_403) == 2
        assert images._unsplash_cooldown_until > time.monotonic()

        # Subsequent call skips Unsplash during cooldown and uses Openverse directly
        calls.clear()
        res_cool = asyncio.run(images._fetch_images("after", "landscape", "demo-key"))
        assert len(res_cool) == 2
        assert calls == ["openverse"]
    finally:
        images._unsplash = orig_unsplash
        images._openverse = orig_openverse
        images._wikimedia = orig_wikimedia
        _reset_state()


def test_fetch_slot_candidates_stops_after_first_matching_fallback() -> None:
    _reset_state()
    queried: list[str] = []
    orig_find = images.find_images
    try:
        async def fake_find(query: str, orientation: str = "landscape", unsplash_key: str = "") -> list[dict[str, Any]]:
            queried.append(query)
            if len(queried) == 1:
                return []
            return [_fake_item("https://images.unsplash.com/steak.jpg", title="Wagyu ribeye steak plated", provider="unsplash")]

        images.find_images = fake_find
        slot = {
            "id": "slot-steak",
            "query": "wagyu ribeye steak plated upscale restaurant",
            "subject_terms": ["wagyu steak", "ribeye plate"],
            "orientation": "landscape",
        }
        result = asyncio.run(images._fetch_slot_candidates(slot, "demo-key", set()))
        assert result is not None
        assert len(queried) == 2  # primary + first matching fallback only (did not exhaust all variants)
    finally:
        images.find_images = orig_find
        _reset_state()


def test_watermark_filter_blocks_stock_domains_and_keywords() -> None:
    assert images._is_watermarked_candidate("https://image.shutterstock.com/steak.jpg") is True
    assert images._is_watermarked_candidate("https://media.gettyimages.com/photos/steak") is True
    assert images._is_watermarked_candidate("https://www.istockphoto.com/photo/dish") is True
    assert images._is_watermarked_candidate("https://cdn.example.com/photo.jpg", source_url="https://stock.adobe.com/item") is True
    assert images._is_watermarked_candidate("https://cdn.example.com/photo-watermarked.jpg") is True
    assert images._is_watermarked_candidate("https://cdn.example.com/photo.jpg", title="Steak Getty Images photo") is True
    assert images._is_watermarked_candidate("https://cdn.example.com/bistro.jpg", source_url="https://foodie.example.com/menu", title="Grilled ribeye steak") is False


def test_ddgs_runs_only_when_openverse_and_wikimedia_empty_and_respects_cooldown() -> None:
    _reset_state()
    calls: list[str] = []
    orig_openverse = images._openverse
    orig_wikimedia = images._wikimedia
    orig_ddgs = images._ddgs
    try:
        # 1. Wikimedia succeeds -> DDGS must NOT be called
        images._openverse = lambda q, o: (calls.append("openverse"), [])[1]
        images._wikimedia = lambda q, o: (calls.append("wikimedia"), [_fake_item("https://upload.wikimedia.org/a.jpg", provider="wikimedia")])[1]
        images._ddgs = lambda q, o: (calls.append("ddgs"), [_fake_item("https://example.com/d.jpg", provider="ddgs")])[1]

        res_wiki = asyncio.run(images._search_open_providers("steak", "landscape"))
        assert res_wiki[0]["provider"] == "wikimedia"
        assert calls == ["openverse", "wikimedia"]

        # 2. Both Openverse & Wikimedia empty -> DDGS is called as Layer 4
        calls.clear()
        images._wikimedia = lambda q, o: (calls.append("wikimedia"), [])[1]
        res_ddgs = asyncio.run(images._search_open_providers("steak", "landscape"))
        assert res_ddgs[0]["provider"] == "ddgs"
        assert calls == ["openverse", "wikimedia", "ddgs"]

        # 3. DDGS rate-limit error sets cooldown and subsequent call skips DDGS
        calls.clear()
        def fake_ddgs_ratelimit(q: str, o: str) -> list[dict[str, Any]]:
            calls.append("ddgs")
            raise RuntimeError("Ratelimit 429 from DuckDuckGo")

        images._ddgs = fake_ddgs_ratelimit
        res_rl = asyncio.run(images._search_open_providers("pasta", "landscape"))
        assert res_rl == []
        assert images._ddgs_cooldown_until > time.monotonic()

        res_cool = asyncio.run(images._search_open_providers("wine", "landscape"))
        assert res_cool == []
        assert calls == ["openverse", "wikimedia", "ddgs", "openverse", "wikimedia"]
    finally:
        images._openverse = orig_openverse
        images._wikimedia = orig_wikimedia
        images._ddgs = orig_ddgs
        _reset_state()


def test_split_retained_media_slots_preserves_valid_media_and_refetches_rejected() -> None:
    from app.workflow.designer import _split_retained_media_slots

    slots = [
        {"id": "slot-hero", "query": "bistro"},
        {"id": "slot-steak", "query": "steak"},
        {"id": "slot-pasta", "query": "pasta"},
    ]
    prior = {
        "slot-hero": {"url": "https://images.unsplash.com/hero.jpg", "provider": "unsplash"},
        "slot-steak": {"url": "https://images.unsplash.com/steak.jpg", "provider": "unsplash"},
        "slot-pasta": {"url": "https://images.unsplash.com/pasta.jpg", "provider": "unsplash"},
    }

    # 1. Static repair (nothing rejected): retain all 3, fetch none
    retained_all, to_fetch_none = _split_retained_media_slots(slots, prior)
    assert set(retained_all.keys()) == {"slot-hero", "slot-steak", "slot-pasta"}
    assert to_fetch_none == []

    # 2. Visual polish rejects slot-steak -> keep hero & pasta, re-fetch only slot-steak
    retained_partial, to_fetch_one = _split_retained_media_slots(
        slots,
        prior,
        rejected_media_slots={"slot-steak"},
        excluded_media_urls={"slot-steak": {"https://images.unsplash.com/steak.jpg"}},
    )
    assert set(retained_partial.keys()) == {"slot-hero", "slot-pasta"}
    assert [s["id"] for s in to_fetch_one] == ["slot-steak"]

    # 3. Missing slot in prior -> only missing slot needs fetching
    retained_missing, to_fetch_missing = _split_retained_media_slots(
        slots,
        {"slot-hero": prior["slot-hero"]},
    )
    assert set(retained_missing.keys()) == {"slot-hero"}
    assert [s["id"] for s in to_fetch_missing] == ["slot-steak", "slot-pasta"]


def test_broken_media_exclusions_targets_broken_url_or_ddgs_fallback() -> None:
    from app.workflow.designer import _broken_media_exclusions

    resolved = {
        "slot-hero": {"url": "https://images.unsplash.com/hero.jpg", "provider": "unsplash"},
        "slot-steak": {"url": "https://hotlink-blocked.example.com/assets/steak-long-url-name.jpg", "provider": "ddgs"},
    }

    # 1. No broken-image QA finding -> returns empty
    assert _broken_media_exclusions({"qa_errors": [{"rule": "button-contrast"}], "resolved_slot_media": resolved}) == {}

    # 2. broken-image snippet contains truncated prefix of the failing URL -> excludes only that slot
    ex_exact = _broken_media_exclusions({
        "qa_errors": [{
            "rule": "broken-image",
            "message": "Image failed",
            "nodes": [{"html": '<img src="https://hotlink-blocked.example.com/assets/steak-long-ur...'}],
        }],
        "resolved_slot_media": resolved,
    })
    assert ex_exact == {"slot-steak": {"https://hotlink-blocked.example.com/assets/steak-long-url-name.jpg"}}

    # 3. broken-image omits URL -> falls back to excluding DDGS slots while keeping Unsplash
    ex_ddgs = _broken_media_exclusions({
        "qa_errors": [{"rule": "broken-image", "message": "Image failed to load"}],
        "resolved_slot_media": resolved,
    })
    assert ex_ddgs == {"slot-steak": {"https://hotlink-blocked.example.com/assets/steak-long-url-name.jpg"}}


def test_soft_subject_match_rescues_cross_term_candidates_without_beating_exact() -> None:
    slot = {
        "id": "dish_pasta_carbonara",
        "query": "rigatoni pasta creamy truffle sauce plate",
        "subject_terms": ["rigatoni pasta", "pasta dish", "creamy pasta"],
        "orientation": "squarish",
    }
    cand_soft = _fake_item("https://example.com/a.jpg", title="Truffle Mushroom Pasta Recipe", provider="ddgs")
    cand_exact = _fake_item("https://example.com/b.jpg", title="Creamy Rigatoni Pasta", provider="ddgs")
    cand_unrelated = _fake_item("https://example.com/c.jpg", title="Sunset beach ocean", provider="ddgs")
    cand_artifact = _fake_item("https://example.com/d.jpg", title="Pasta cartoon clipart", provider="ddgs")

    score_soft = images._candidate_relevance(cand_soft, slot)
    score_exact = images._candidate_relevance(cand_exact, slot)
    score_unrelated = images._candidate_relevance(cand_unrelated, slot)
    score_artifact = images._candidate_relevance(cand_artifact, slot)

    assert score_soft is not None and score_soft >= images.SOFT_SUBJECT_MIN_RELEVANCE >= images.MIN_IMAGE_RELEVANCE
    assert score_exact is not None and score_exact > score_soft
    assert score_unrelated == 0.0
    assert score_artifact == 0.0
