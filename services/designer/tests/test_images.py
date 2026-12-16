import asyncio
import importlib.util
import io
import logging
import sys
from pathlib import Path

import pytest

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


def test_multiword_subject_terms_require_full_phrase_not_partial_overlap():
    slot = {
        "query": "tennis court outdoor",
        "purpose": "Facility card",
        "alt": "Tennis court",
        "subject_terms": ["tennis court", "paddle court"],
    }
    wrong_court = {
        "title": "Outdoor basketball court",
        "description": "Public court with hoop",
        "tags": ["court", "outdoor"],
    }
    matching_court = {
        "title": "Outdoor tennis court in sunlight",
        "description": "Green hard court",
        "tags": ["sport"],
    }
    alternative_court = {
        "title": "Paddle court facility",
        "description": "Outdoor facility",
        "tags": [],
    }

    assert images._candidate_relevance(wrong_court, slot) == 0.0
    assert images._candidate_relevance(matching_court, slot) >= images.MIN_IMAGE_RELEVANCE
    assert images._candidate_relevance(alternative_court, slot) >= images.MIN_IMAGE_RELEVANCE


def test_wikimedia_strips_html_metadata_and_filters_dimensions_and_squarish(monkeypatch):
    payload = {
        "query": {
            "pages": {
                "1": {
                    "title": "File:Small.jpg",
                    "imageinfo": [{"thumburl": "https://upload.wikimedia.org/small.jpg", "thumbwidth": 200, "thumbheight": 200, "extmetadata": {}}],
                },
                "2": {
                    "title": "File:TooWide.jpg",
                    "imageinfo": [{"thumburl": "https://upload.wikimedia.org/wide.jpg", "thumbwidth": 1200, "thumbheight": 600, "extmetadata": {}}],
                },
                "3": {
                    "title": "File:SquareGarden.jpg",
                    "imageinfo": [{
                        "thumburl": "https://upload.wikimedia.org/square.jpg",
                        "thumbwidth": 800,
                        "thumbheight": 750,
                        "descriptionurl": "https://commons.wikimedia.org/wiki/File:SquareGarden.jpg",
                        "extmetadata": {
                            "ImageDescription": {"value": "<p>Community <b>garden</b> &amp; path</p>"},
                            "Artist": {"value": '<a href="https://example.com">Alex</a>'},
                            "LicenseShortName": {"value": "CC BY-SA 4.0"},
                        },
                    }],
                },
            }
        }
    }
    monkeypatch.setattr(images, "_get", lambda url, headers=None: payload)

    results = images._wikimedia("garden", "squarish")

    assert len(results) == 1
    assert results[0]["url"] == "https://upload.wikimedia.org/square.jpg"
    assert results[0]["description"] == "Community garden & path"
    assert results[0]["author"] == "Alex"
    assert results[0]["license"] == "CC BY-SA 4.0"


def test_candidate_dimensions_ok_rejects_tiny_and_extreme_aspect_ratios():
    assert images._candidate_dimensions_ok({"width": 300, "height": 300}, "squarish") is False
    assert images._candidate_dimensions_ok({"width": 1600, "height": 300}, "landscape") is False
    assert images._candidate_dimensions_ok({"width": 600, "height": 900}, "landscape") is False
    assert images._candidate_dimensions_ok({"width": 900, "height": 600}, "landscape") is True
    assert images._candidate_dimensions_ok({"width": None, "height": None}, "landscape") is True


def test_track_unsplash_selection_uses_get_method(monkeypatch):
    captured = {}

    class DummyResponse(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(req, timeout=None):
        captured["method"] = req.get_method()
        captured["data"] = req.data
        captured["url"] = req.full_url
        captured["auth"] = req.get_header("Authorization")
        return DummyResponse(b"{}")

    monkeypatch.setattr(images.urllib.request, "urlopen", fake_urlopen)

    images._track_unsplash_selection("https://api.unsplash.com/photos/1/download", "secret-key")

    assert captured["method"] == "GET"
    assert captured["data"] is None
    assert captured["auth"] == "Client-ID secret-key"


def test_resolve_media_slots_deduplicates_urls_across_slots(monkeypatch):
    clear_image_cache()
    candidates = [
        {"url": "https://images.example/photo-1.jpg", "title": "Garden patio", "provider": "openverse"},
        {"url": "https://images.example/photo-2.jpg", "title": "Garden patio view", "provider": "openverse"},
    ]

    async def fake_find_images(query, orientation="landscape", unsplash_key=""):
        return candidates

    monkeypatch.setattr(images, "find_images", fake_find_images)
    slots = [
        {"id": "slot-a", "query": "garden patio", "subject_terms": ["garden"]},
        {"id": "slot-b", "query": "garden patio", "subject_terms": ["garden"]},
    ]

    resolved = asyncio.run(images.resolve_media_slots(slots))

    assert resolved["slot-a"]["url"] == "https://images.example/photo-1.jpg"
    assert resolved["slot-b"]["url"] == "https://images.example/photo-2.jpg"
    clear_image_cache()


def test_resolve_media_slots_respects_excluded_urls_and_falls_back_to_next_candidate(monkeypatch):
    clear_image_cache()
    candidates = [
        {"url": "https://images.example/bad.jpg", "title": "Green lawn", "provider": "openverse"},
        {"url": "https://images.example/good.jpg", "title": "Green lawn yard", "provider": "openverse"},
    ]

    async def fake_find_images(query, orientation="landscape", unsplash_key=""):
        return candidates

    monkeypatch.setattr(images, "find_images", fake_find_images)
    slot = {"id": "hero", "query": "green lawn", "subject_terms": ["lawn"]}

    resolved = asyncio.run(images.resolve_media_slots([slot], excluded_urls={"hero": {"https://images.example/bad.jpg"}}))
    assert resolved["hero"]["url"] == "https://images.example/good.jpg"

    exhausted = asyncio.run(images.resolve_media_slots(
        [slot],
        excluded_urls={"hero": {"https://images.example/bad.jpg", "https://images.example/good.jpg"}},
    ))
    assert exhausted == {}
    clear_image_cache()


def test_three_word_subject_terms_use_tiered_scoring_above_two_word_match():
    slot = {
        "query": "pet studio portrait",
        "purpose": "Profile card",
        "alt": "Pet portrait",
        "subject_terms": ["pet studio portrait"],
    }
    exact_match = {
        "title": "Pet studio portrait",
        "description": "Studio shot of a pet",
        "tags": [],
    }
    two_of_three = {
        "title": "Cute pet portrait",
        "description": "Natural light",
        "tags": [],
    }
    one_of_three = {
        "title": "Modern art studio",
        "description": "Empty room",
        "tags": [],
    }

    exact_score = images._candidate_relevance(exact_match, slot)
    partial_score = images._candidate_relevance(two_of_three, slot)
    mismatch_score = images._candidate_relevance(one_of_three, slot)

    assert exact_score >= images.EXACT_SUBJECT_MIN_RELEVANCE
    assert images.PARTIAL_SUBJECT_MIN_RELEVANCE <= partial_score < exact_score
    assert mismatch_score == 0.0


def test_screen_spec_requires_subject_terms_on_media_slots():
    pydantic = pytest.importorskip("pydantic")
    from app.workflow.schemas import ScreenSpec

    with pytest.raises(pydantic.ValidationError):
        ScreenSpec(
            id="home",
            name="Home",
            media_slots=[{"id": "hero", "query": "modern lobby", "subject_terms": []}],
        )


def test_query_variants_fall_back_to_two_word_slices_and_subject_terms():
    variants = images._query_variants({
        "query": "genz streetwear hoodie",
        "subject_terms": ["hoodie", "Streetwear", "HOODIE"],
    })
    assert variants == [
        "genz streetwear hoodie",
        "streetwear hoodie",
        "hoodie",
        "Streetwear",
    ]
    assert len(variants) == images.MAX_IMAGE_QUERY_VARIANTS

    two_word_variants = images._query_variants({
        "query": "studio hoodie",
        "subject_terms": ["hoodie"],
    })
    assert two_word_variants == ["studio hoodie", "hoodie"]


def test_resolve_shared_media_slots_shares_pool_across_owners_and_prefers_distinct_urls(monkeypatch):
    clear_image_cache()
    async def fake_find_images_multi(query, orientation="landscape", unsplash_key=""):
        if query == "hoodie":
            return [
                {"url": "https://images.example/hoodie-1.jpg", "title": "Streetwear hoodie portrait", "provider": "openverse"},
                {"url": "https://images.example/hoodie-2.jpg", "title": "Hoodie studio look", "provider": "openverse"},
            ]
        return []

    monkeypatch.setattr(images, "find_images", fake_find_images_multi)
    slots_by_owner = {
        "a": [{"id": "hero", "query": "hoodie", "subject_terms": ["hoodie"]}],
        "b": [{"id": "hero", "query": "minimal hoodie editorial", "subject_terms": ["minimal hoodie"]}],
        "c": [{"id": "hero", "query": "neon hoodie lookbook", "subject_terms": ["neon hoodie"]}],
    }

    selected_by_owner, pool = asyncio.run(images.resolve_shared_media_slots(slots_by_owner))

    assert len(pool["hero"]) == 2
    assert selected_by_owner["a"]["hero"]["url"] == "https://images.example/hoodie-1.jpg"
    assert selected_by_owner["b"]["hero"]["url"] == "https://images.example/hoodie-2.jpg"
    assert selected_by_owner["c"]["hero"]["url"] == "https://images.example/hoodie-1.jpg"

    async def fake_find_images_single(query, orientation="landscape", unsplash_key=""):
        if query == "hoodie":
            return [{"url": "https://images.example/only-hoodie.jpg", "title": "Hoodie photo", "provider": "openverse"}]
        return []

    monkeypatch.setattr(images, "find_images", fake_find_images_single)
    single_selected, _ = asyncio.run(images.resolve_shared_media_slots(slots_by_owner))
    assert single_selected["a"]["hero"]["url"] == "https://images.example/only-hoodie.jpg"
    assert single_selected["b"]["hero"]["url"] == "https://images.example/only-hoodie.jpg"
    assert single_selected["c"]["hero"]["url"] == "https://images.example/only-hoodie.jpg"
    clear_image_cache()


def test_resolve_media_slots_uses_extra_candidates_by_slot_while_respecting_excluded_urls(monkeypatch):
    clear_image_cache()
    async def fake_find_images(query, orientation="landscape", unsplash_key=""):
        return []

    monkeypatch.setattr(images, "find_images", fake_find_images)
    slot = {"id": "hero", "query": "empty query", "subject_terms": ["hoodie"]}
    pool = {
        "hero": [
            {"url": "https://images.example/bad.jpg", "title": "Hoodie studio", "provider": "openverse"},
            {"url": "https://images.example/good.jpg", "title": "Hoodie editorial", "provider": "openverse"},
        ]
    }

    resolved = asyncio.run(images.resolve_media_slots(
        [slot],
        excluded_urls={"hero": {"https://images.example/bad.jpg"}},
        extra_candidates_by_slot=pool,
    ))
    assert resolved["hero"]["url"] == "https://images.example/good.jpg"
    clear_image_cache()


def test_normalize_subject_terms_strips_modifiers_and_keeps_fallback():
    assert images._normalize_subject_terms("crab plate") == {"crab"}
    assert images._normalize_subject_terms("organic seafood") == {"seafood"}
    assert images._normalize_subject_terms("modern minimalist") == {"modern", "minimalist"}

    slot = {
        "query": "vietnamese fresh crab seafood",
        "purpose": "Menu dish card",
        "alt": "Crab dish",
        "subject_terms": ["crab plate", "organic seafood"],
    }
    real_crab = {
        "title": "Roasted mud crab dish",
        "description": "Steamed crab garnished with herbs",
        "tags": ["crab", "seafood"],
    }
    assert images._candidate_relevance(real_crab, slot) >= images.EXACT_SUBJECT_MIN_RELEVANCE


def test_openverse_requests_photographs_and_negative_artifacts_are_rejected(monkeypatch):
    captured_urls = []

    def fake_get(url, headers=None):
        captured_urls.append(url)
        return {
            "results": [
                {
                    "url": "https://images.example/stock.jpg",
                    "width": 1200,
                    "height": 800,
                    "title": "Seafood crab",
                    "description": "",
                    "tags": [],
                    "source": "stocksnap",
                    "license": "cc0",
                }
            ]
        }

    monkeypatch.setattr(images, "_get", fake_get)
    results = images._openverse("crab", "landscape")
    assert len(captured_urls) == 1
    assert "category=photograph" in captured_urls[0]
    assert results[0]["source"] == "stocksnap"

    slot = {"query": "fresh crab seafood", "subject_terms": ["crab"]}
    ceramic_crab_plate = {
        "title": "Blue crab plate",
        "description": "Hand-painted ceramic pottery crab plate",
        "tags": ["crab", "pottery"],
    }
    assert images._candidate_relevance(ceramic_crab_plate, slot) == 0.0

    explicit_ceramic_slot = {"query": "ceramic crab plate", "subject_terms": ["ceramic", "pottery"]}
    assert images._candidate_relevance(ceramic_crab_plate, explicit_ceramic_slot) >= images.MIN_IMAGE_RELEVANCE


def test_weighted_metadata_preferred_source_and_junk_title_ranking():
    slot = {"query": "mountain cabin", "purpose": "Lodging showcase", "subject_terms": ["cabin"]}
    title_match = {
        "title": "Wooden mountain cabin in pine woods",
        "description": "",
        "tags": [],
        "source": "flickr",
    }
    tag_only_match = {
        "title": "Sunset landscape view",
        "description": "Evening hike",
        "tags": ["mountain", "cabin"],
        "source": "flickr",
    }
    preferred_stock = {
        "title": "Wooden mountain cabin in pine woods",
        "description": "",
        "tags": [],
        "source": "stocksnap",
    }
    junk_title = {
        "title": "DSC_1024",
        "description": "Mountain cabin",
        "tags": ["mountain", "cabin"],
        "source": "flickr",
    }

    assert images._candidate_relevance(title_match, slot) > images._candidate_relevance(tag_only_match, slot)
    assert images._candidate_relevance(preferred_stock, slot) > images._candidate_relevance(title_match, slot)
    assert images._candidate_relevance(tag_only_match, slot) > images._candidate_relevance(junk_title, slot)


def test_match_project_media_matches_by_slot_id_and_cross_feature_semantics():
    registry = [
        {
            "slot_id": "menu_crab",
            "url": "https://images.example/crab-1.jpg",
            "title": "Roasted crab dish",
            "alt": "Crab with sauce",
            "subject_terms": ["crab", "seafood"],
            "orientation": "squarish",
        },
        {
            "slot_id": "hero",
            "url": "https://images.example/dog-1.jpg",
            "title": "Happy dog portrait",
            "alt": "Dog",
            "subject_terms": ["dog"],
            "orientation": "landscape",
        },
    ]

    exact_slot = images.match_project_media(
        {"id": "menu_crab", "query": "crab dish", "subject_terms": ["crab"], "alt": "Cua xot me"},
        registry,
    )
    assert exact_slot is not None
    assert exact_slot["url"] == "https://images.example/crab-1.jpg"
    assert exact_slot["reused_from_registry"] is True
    assert exact_slot["alt"] == "Cua xot me"

    # Exact slot_id with conflicting subject_terms must NOT blindly reuse wrong photo.
    mismatched_hero = images.match_project_media(
        {"id": "hero", "query": "mountain cabin", "subject_terms": ["cabin"]},
        registry,
    )
    assert mismatched_hero is None

    # Different slot_id in another feature reuses matching subject photo.
    cross_feature = images.match_project_media(
        {"id": "cart_item_crab", "query": "crab seafood", "subject_terms": ["crab"]},
        registry,
    )
    assert cross_feature is not None
    assert cross_feature["url"] == "https://images.example/crab-1.jpg"

    # Respects blocked_urls and used_urls.
    assert images.match_project_media(
        {"id": "cart_item_crab", "query": "crab", "subject_terms": ["crab"]},
        registry,
        blocked_urls={"https://images.example/crab-1.jpg"},
    ) is None
    assert images.match_project_media(
        {"id": "cart_item_crab", "query": "crab", "subject_terms": ["crab"]},
        registry,
        used_urls={"https://images.example/crab-1.jpg"},
    ) is None


def test_resolve_media_slots_reuses_project_media_without_calling_provider(monkeypatch):
    clear_image_cache()
    fetched_queries = []

    async def fake_find_images(query, orientation="landscape", unsplash_key=""):
        fetched_queries.append(query)
        return [{"url": "https://images.example/new-beef.jpg", "title": "Grilled beef dish", "provider": "openverse"}]

    monkeypatch.setattr(images, "find_images", fake_find_images)
    project_media = [
        {
            "slot_id": "crab_card",
            "url": "https://images.example/project-crab.jpg",
            "title": "Crab dish",
            "subject_terms": ["crab"],
            "orientation": "squarish",
        }
    ]
    slots = [
        {"id": "cart_crab", "query": "crab seafood", "subject_terms": ["crab"]},
        {"id": "beef_card", "query": "grilled beef", "subject_terms": ["beef"]},
    ]

    resolved = asyncio.run(images.resolve_media_slots(slots, project_media=project_media))

    assert resolved["cart_crab"]["url"] == "https://images.example/project-crab.jpg"
    assert resolved["cart_crab"]["reused_from_registry"] is True
    assert resolved["beef_card"]["url"] == "https://images.example/new-beef.jpg"
    assert fetched_queries == ["grilled beef"]
    clear_image_cache()


def test_resolve_feature_media_slots_keeps_urls_consistent_across_screens(monkeypatch):
    clear_image_cache()
    call_count = 0

    async def fake_find_images(query, orientation="landscape", unsplash_key=""):
        nonlocal call_count
        call_count += 1
        # Simulate provider returning different URLs if searched separately per screen.
        return [{
            "url": f"https://images.example/crab-variant-{call_count}.jpg",
            "title": "Seafood crab dish",
            "provider": "openverse",
        }]

    monkeypatch.setattr(images, "find_images", fake_find_images)
    screens_slots = [
        ("screen-menu", [{"id": "dish_1", "query": "fresh crab", "subject_terms": ["crab"], "orientation": "squarish"}]),
        ("screen-cart", [{"id": "cart_crab", "query": "crab item", "subject_terms": ["crab"], "orientation": "squarish"}]),
        ("screen-checkout", [{"id": "dish_1", "query": "crab thumbnail", "subject_terms": ["crab"], "orientation": "squarish"}]),
    ]

    by_screen, newly_resolved = asyncio.run(images.resolve_feature_media_slots(screens_slots))

    url_menu = by_screen["screen-menu"]["dish_1"]["url"]
    url_cart = by_screen["screen-cart"]["cart_crab"]["url"]
    url_checkout = by_screen["screen-checkout"]["dish_1"]["url"]
    assert url_menu == url_cart == url_checkout
    assert newly_resolved["dish_1"]["url"] == url_menu
    clear_image_cache()
