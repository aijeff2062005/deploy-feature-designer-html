"""Unit tests for the 5-topology project prototype classifier."""

from types import SimpleNamespace

from app.api.prototype import build_project_prototype


def _make_screen(screen_id: str, gotos: list[str] | None = None, name: str | None = None) -> SimpleNamespace:
    buttons = "".join(f'<button data-goto="{target}">Go {target}</button>' for target in (gotos or []))
    return SimpleNamespace(
        id=screen_id,
        name=name or screen_id,
        platform="mobile",
        width=390,
        version=1,
        html=f"<div>{buttons}</div>",
    )


def _entry(sid: str, title: str, screen_specs: list[tuple[str, list[str]]]) -> tuple:
    session = SimpleNamespace(id=sid, title=title)
    screens = [_make_screen(sc_id, gotos) for sc_id, gotos in screen_specs]
    return (session, screens, {})


def test_linear_without_cross_links_adds_handoffs():
    entries = [
        _entry("f1", "Feature 1", [("s1-a", ["s1-b"]), ("s1-b", [])]),
        _entry("f2", "Feature 2", [("s2-a", ["s2-b"]), ("s2-b", [])]),
        _entry("f3", "Feature 3", [("s3-a", [])]),
    ]
    proto = build_project_prototype("PRJ-TEST", entries)
    assert proto.architecture == "linear"
    assert proto.hub_screen_keys == []
    assert proto.tab_screen_keys == []
    assert proto.is_multi_flow is False
    handoffs = [e for e in proto.edges if e.kind == "handoff"]
    assert [(e.from_key, e.to_key) for e in handoffs] == [
        ("f1:s1-b", "f2:s2-a"),
        ("f2:s2-b", "f3:s3-a"),
    ]


def test_linear_with_explicit_forward_chain_and_loopback_velostay_pattern():
    entries = [
        _entry("f1", "Auth & Profile", [("login", ["profile"]), ("profile", ["search"])]),
        _entry("f2", "Search & Room", [("search", ["room"]), ("room", ["guest-info"])]),
        _entry("f3", "Guest Info", [("guest-info", ["hold-room"]), ("hold-room", ["checkout"])]),
        _entry("f4", "Checkout", [("checkout", ["booking-done"]), ("booking-done", ["booking-detail"])]),
        _entry("f5", "Check-in & Cancel", [("booking-detail", ["qr-code", "cancel"]), ("qr-code", ["history"]), ("cancel", ["history"])]),
        _entry("f6", "History & Vouchers", [("history", ["vouchers"]), ("vouchers", ["search"])]),
    ]
    proto = build_project_prototype("PRJ-LINEAR-LOOP", entries)
    assert proto.architecture == "linear"
    assert proto.hub_screen_keys == []
    assert proto.tab_screen_keys == []
    assert proto.is_multi_flow is False
    assert [e for e in proto.edges if e.kind == "handoff"] == []
    assert any(e.direction == "back" and e.to_key == "f2:search" for e in proto.edges)


def test_hub_and_spoke_urbanlife_pattern():
    entries = [
        _entry("f1", "Central Hub", [("home-hub", ["billing", "amenities", "feedback"])]),
        _entry("f2", "Billing", [("billing", ["pay-done"]), ("pay-done", ["home-hub"])]),
        _entry("f3", "Amenities", [("amenities", ["book-slot"]), ("book-slot", ["home-hub"])]),
        _entry("f4", "Feedback", [("feedback", ["home-hub"])]),
    ]
    proto = build_project_prototype("PRJ-HUB", entries)
    assert proto.architecture == "hub_and_spoke"
    assert proto.hub_screen_keys == ["f1:home-hub"]
    assert proto.tab_screen_keys == []
    assert proto.feature_layers == {1: 0, 2: 1, 3: 1, 4: 1}
    assert proto.is_multi_flow is False


def test_hierarchical_multi_level_branching():
    entries = [
        _entry("f1", "Root Catalog", [("catalog", ["product-flow", "service-flow"])]),
        _entry("f2", "Product Flow", [("product-flow", ["cart-flow"])]),
        _entry("f3", "Service Flow", [("service-flow", ["schedule-flow"])]),
        _entry("f4", "Cart Checkout", [("cart-flow", [])]),
        _entry("f5", "Service Schedule", [("schedule-flow", [])]),
    ]
    proto = build_project_prototype("PRJ-HIER", entries)
    assert proto.architecture == "hierarchical"
    assert proto.hub_screen_keys == []
    assert proto.tab_screen_keys == []
    assert proto.feature_layers == {1: 0, 2: 1, 3: 1, 4: 2, 5: 2}
    assert proto.is_multi_flow is False


def test_tabbed_peer_navigation():
    entries = [
        _entry("f1", "Tab Home", [("tab-home", ["tab-explore", "tab-orders", "home-detail"])]),
        _entry("f2", "Tab Explore", [("tab-explore", ["tab-home", "tab-orders"])]),
        _entry("f3", "Tab Orders", [("tab-orders", ["tab-home", "tab-explore", "order-detail"])]),
    ]
    proto = build_project_prototype("PRJ-TAB", entries)
    assert proto.architecture == "tabbed"
    assert proto.tab_screen_keys == ["f1:tab-home", "f2:tab-explore", "f3:tab-orders"]
    assert proto.hub_screen_keys == []
    assert proto.is_multi_flow is False


def test_network_complex_mesh():
    entries = [
        _entry("f1", "Module A", [("a1", ["b1", "d1"])]),
        _entry("f2", "Module B", [("b1", ["a1", "c1"])]),
        _entry("f3", "Module C", [("c1", ["a1", "b1", "d1"])]),
        _entry("f4", "Module D", [("d1", ["b1", "c1"])]),
    ]
    proto = build_project_prototype("PRJ-NET", entries)
    assert proto.architecture == "network"
    assert proto.is_multi_flow is False


def test_multi_flow_disconnected_components():
    entries = [
        _entry("f1", "Customer Step 1", [("c1", ["c2"])]),
        _entry("f2", "Customer Step 2", [("c2", [])]),
        _entry("f3", "Admin Step 1", [("a1", ["a2"])]),
        _entry("f4", "Admin Step 2", [("a2", [])]),
    ]
    proto = build_project_prototype("PRJ-MULTI", entries)
    assert proto.architecture == "linear"
    assert proto.is_multi_flow is True
