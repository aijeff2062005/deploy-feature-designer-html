import asyncio
import importlib.util
import logging
import sys
from pathlib import Path

_IMAGE_MODULE_PATH = Path(__file__).parents[1] / "app" / "render" / "images.py"
_IMAGE_SPEC = importlib.util.spec_from_file_location("designer_images", _IMAGE_MODULE_PATH)
assert _IMAGE_SPEC and _IMAGE_SPEC.loader
images = importlib.util.module_from_spec(_IMAGE_SPEC)
sys.modules[_IMAGE_SPEC.name] = images
_IMAGE_SPEC.loader.exec_module(images)


def clear_image_cache():
    images._cache.clear()
    images._cache_expiry.clear()
    images._inflight.clear()


def test_query_variants_are_derived_from_the_slot_contract():
    variants = images._query_variants({
        "query": "animal shelter dog adoption portrait",
        "purpose": "Profile photography",
        "alt": "A pet available for adoption",
    })

    assert variants == [
        "animal shelter dog adoption portrait",
        "animal shelter dog",
        "dog adoption portrait",
    ]


def test_subject_terms_reject_a_high_text_match_for_the_wrong_photo_subject():
    slot = {
        "query": "animal shelter cat adoption portrait",
        "purpose": "Adoptable animal profile",
        "alt": "A kitten waiting for adoption",
        "subject_terms": ["cat", "kitten"],
    }
    dog_result = {
        "title": "Dog portrait at an animal rescue shelter",
        "description": "A friendly dog available for adoption",
        "tags": ["animal", "shelter", "adoption"],
    }
    cat_result = {
        "title": "Kitten portrait at a rescue shelter",
        "description": "A cat waiting for adoption",
        "tags": ["animal", "shelter", "adoption"],
    }

    assert images._candidate_relevance(dog_result, slot) == 0.0
    assert images._candidate_relevance(cat_result, slot) >= images.MIN_IMAGE_RELEVANCE


def test_subject_contract_rejects_results_without_descriptive_metadata():
    assert images._candidate_relevance(
        {"url": "https://images.example/no-metadata.jpg"},
        {"query": "animal adoption cat", "subject_terms": ["cat"]},
    ) == 0.0


def test_find_images_logs_provider_counts_and_caches_results(monkeypatch, caplog):
    clear_image_cache()
    caplog.set_level(logging.INFO, logger="designer_agent.images")
    candidate = {"url": "https://images.example/dog.jpg", "title": "Dog portrait", "provider": "openverse"}
    calls = {"openverse": 0, "wikimedia": 0}

    def openverse(query, orientation):
        calls["openverse"] += 1
        return [candidate]

    def wikimedia(query, orientation):
        calls["wikimedia"] += 1
        return []

    monkeypatch.setattr(images, "_openverse", openverse)
    monkeypatch.setattr(images, "_wikimedia", wikimedia)

    async def run():
        first = await images.find_images("dog portrait")
        second = await images.find_images("dog portrait")
        return first, second

    first, second = asyncio.run(run())

    assert first == second == [candidate]
    assert calls == {"openverse": 1, "wikimedia": 1}
    assert "provider=openverse" in caplog.text
    assert "results=1" in caplog.text
    clear_image_cache()


def test_resolve_media_slots_uses_a_broader_query_variant(monkeypatch, caplog):
    clear_image_cache()
    caplog.set_level(logging.INFO, logger="designer_agent.images")
    candidate = {
        "url": "https://images.example/adoptable-dog.jpg",
        "title": "Dog adoption portrait",
        "provider": "openverse",
        "license": "CC BY",
    }
    requested = []

    async def fake_find_images(query, orientation="landscape", unsplash_key=""):
        requested.append(query)
        return [candidate] if query == "rescue dog adoption" else []

    monkeypatch.setattr(images, "find_images", fake_find_images)
    slot = {
        "id": "profile-photo",
        "query": "rescue dog adoption center",
        "purpose": "Available animal profile",
        "alt": "Dog looking for a home",
        "orientation": "portrait",
    }

    resolved = asyncio.run(images.resolve_media_slots([slot]))

    assert requested[0] == "rescue dog adoption center"
    assert "rescue dog adoption" in requested
    assert "dog adoption center" in requested
    assert resolved["profile-photo"]["url"] == candidate["url"]
    assert resolved["profile-photo"]["alt"] == slot["alt"]
    assert "Image candidate selected" in caplog.text
    clear_image_cache()


def test_no_match_is_bounded_logged_and_keeps_the_slot_optional(monkeypatch, caplog):
    clear_image_cache()
    caplog.set_level(logging.INFO, logger="designer_agent.images")
    monkeypatch.setattr(images, "MEDIA_SEARCH_BUDGET_SECONDS", 0.01)

    async def slow_find_images(query, orientation="landscape", unsplash_key=""):
        await asyncio.sleep(1)
        return []

    monkeypatch.setattr(images, "find_images", slow_find_images)
    slot = {"id": "hero-image", "query": "project-specific scene", "purpose": "Hero scene"}

    resolved = asyncio.run(images.resolve_media_slots([slot]))

    assert resolved == {}
    assert "Image search budget exceeded" in caplog.text
    assert "No image candidate matched" in caplog.text


def test_inject_media_slots_uses_transparent_fallback_for_unresolved_tokens():
    token = images.media_slot_token("profile-photo")
    html = f'<div class="photo-fallback"><img src="{token}" alt="Pet profile"></div>'

    rendered = images.inject_media_slots(html, {}, ["profile-photo"])

    assert token not in rendered
    assert "data:image/gif;base64," in rendered
    assert 'class="photo-fallback"' in rendered
