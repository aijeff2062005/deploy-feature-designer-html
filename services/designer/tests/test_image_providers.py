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
    try:
        def fake_openverse(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("openverse")
            return []

        def fake_wikimedia_429(query: str, orientation: str) -> list[dict[str, Any]]:
            calls.append("wikimedia")
            raise urllib.error.HTTPError("https://commons.wikimedia.org", 429, "Too Many Requests", {}, None)

        images._openverse = fake_openverse
        images._wikimedia = fake_wikimedia_429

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
