"""Project-wide interactive prototype graph (screens, data-goto links, cross-feature handoffs)."""

from __future__ import annotations

import asyncio
import base64
import json
import re
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/v1", tags=["Prototype"])

_GOTO_RE = re.compile(r'data-goto\s*=\s*["\']([^"\']+)["\']', re.I)
_STATE_RE = re.compile(r'data-state(?:-hide)?\s*=\s*["\']([^"\']+)["\']', re.I)
_CONTRACT_RE = re.compile(r"<!--\s*BA_SCREEN_CONTRACT_B64:([A-Za-z0-9_=-]+)\s*-->")


PrototypeArchitecture = Literal["linear", "hub_and_spoke", "hierarchical", "tabbed", "network"]


class PrototypeFeature(BaseModel):
    index: int
    session_id: str
    title: str
    screen_keys: list[str]
    entry_screen_key: str | None = None
    exit_screen_key: str | None = None


class PrototypeScreen(BaseModel):
    key: str
    id: str
    name: str
    session_id: str
    session_title: str
    feature_index: int
    platform: str
    width: int
    version: int
    gotos: list[str]
    states: list[str]


class PrototypeEdge(BaseModel):
    from_key: str
    to_key: str
    kind: Literal["internal", "cross_feature", "handoff"]
    direction: Literal["forward", "back"] = "forward"
    label: str | None = None


class ProjectPrototype(BaseModel):
    project_id: str
    start_screen_key: str | None
    architecture: PrototypeArchitecture = "linear"
    hub_screen_keys: list[str] = Field(default_factory=list)
    tab_screen_keys: list[str] = Field(default_factory=list)
    feature_layers: dict[int, int] = Field(default_factory=dict)
    is_multi_flow: bool = False
    architecture_reason: str = ""
    features: list[PrototypeFeature]
    screens: list[PrototypeScreen]
    edges: list[PrototypeEdge]


def _extract_gotos(html: str) -> list[str]:
    seen: list[str] = []
    for target in _GOTO_RE.findall(html):
        t = target.strip()
        if t and t not in seen:
            seen.append(t)
    return seen


def _extract_states(html: str) -> list[str]:
    seen: list[str] = []
    for raw in _STATE_RE.findall(html):
        for name in raw.split():
            if name and name not in seen:
                seen.append(name)
    return seen


def _extract_contract_items(runs: list[object]) -> list[dict[str, object]]:
    """Read BA_SCREEN_CONTRACT_B64 item list from the latest matching run."""
    for run in reversed(runs):
        prompt = getattr(run, "prompt", None) or ""
        match = _CONTRACT_RE.search(prompt)
        if not match:
            continue
        try:
            padded = match.group(1) + "=" * (-len(match.group(1)) % 4)
            raw = base64.urlsafe_b64decode(padded).decode("utf-8", "ignore")
            items = json.loads(raw)
            if isinstance(items, list):
                return [it for it in items if isinstance(it, dict)]
        except Exception:
            continue
    return []


def _extract_contract_order(runs: list[object]) -> dict[str, int]:
    """Read BA_SCREEN_CONTRACT_B64 sequence order from a session's runs."""
    order: dict[str, int] = {}
    for idx, item in enumerate(_extract_contract_items(runs)):
        sid = str(item.get("screen_id") or item.get("id") or item.get("slug") or "").strip()
        if not sid:
            continue
        seq = item.get("sequence")
        order[sid] = int(seq) if isinstance(seq, int) or (isinstance(seq, str) and seq.isdigit()) else idx + 1
    return order


def _extract_contract_actions(runs: list[object]) -> dict[str, list[str]]:
    """Read BA_SCREEN_CONTRACT_B64 per-screen action descriptions from a session's runs."""
    actions_map: dict[str, list[str]] = {}
    for item in _extract_contract_items(runs):
        sid = str(item.get("screen_id") or item.get("id") or item.get("slug") or "").strip()
        if not sid:
            continue
        acts = item.get("actions")
        if isinstance(acts, list):
            cleaned = [str(a).strip() for a in acts if str(a).strip()]
            if cleaned:
                actions_map[sid] = cleaned
    return actions_map


def _classify_architecture(
    features: list[PrototypeFeature],
    screens: list[PrototypeScreen],
    edges: list[PrototypeEdge],
) -> tuple[
    PrototypeArchitecture,
    list[str],
    list[str],
    dict[int, int],
    bool,
    str,
]:
    """Classify project flow into 5 standard UX topologies and compute layout hints."""
    cross_edges = [e for e in edges if e.kind == "cross_feature"]
    key_to_feature = {sc.key: sc.feature_index for sc in screens}
    screen_order = {sc.key: idx for idx, sc in enumerate(screens)}

    if not cross_edges:
        layers = {f.index: i for i, f in enumerate(features)}
        return (
            "linear",
            [],
            [],
            layers,
            False,
            "Các tính năng đi tuần tự theo thứ tự thiết kế.",
        )

    screen_out_features: dict[str, set[int]] = {}
    screen_in_features: dict[str, set[int]] = {}
    feat_adj_fwd: dict[int, set[int]] = {}
    feat_in_fwd: dict[int, set[int]] = {}
    feat_undirected: dict[int, set[int]] = {f.index: set() for f in features}
    fwd_pairs: set[tuple[int, int]] = set()
    back_pairs: set[tuple[int, int]] = set()
    directed_screen_edges: set[tuple[str, str]] = set()

    for edge in cross_edges:
        sf = key_to_feature.get(edge.from_key)
        tf = key_to_feature.get(edge.to_key)
        if sf is None or tf is None or sf == tf:
            continue
        directed_screen_edges.add((edge.from_key, edge.to_key))
        screen_out_features.setdefault(edge.from_key, set()).add(tf)
        screen_in_features.setdefault(edge.to_key, set()).add(sf)
        feat_undirected.setdefault(sf, set()).add(tf)
        feat_undirected.setdefault(tf, set()).add(sf)
        if edge.direction == "forward":
            feat_adj_fwd.setdefault(sf, set()).add(tf)
            feat_in_fwd.setdefault(tf, set()).add(sf)
            fwd_pairs.add((sf, tf))
        else:
            back_pairs.add((sf, tf))

    # Count connected components across features to detect disconnected multi-flow projects.
    is_multi_flow = False
    if len(features) > 1:
        visited: set[int] = set()
        components = 0
        for feat in features:
            if feat.index in visited:
                continue
            components += 1
            stack = [feat.index]
            while stack:
                curr = stack.pop()
                if curr in visited:
                    continue
                visited.add(curr)
                for nxt in feat_undirected.get(curr, set()):
                    if nxt not in visited:
                        stack.append(nxt)
        is_multi_flow = components > 1

    # 1. Tabbed: peer multi-tab navigation (bidirectional links forming a 2-core across >= 2 features).
    peer_adj: dict[str, set[str]] = {}
    for u, v in directed_screen_edges:
        if (v, u) in directed_screen_edges and key_to_feature.get(u) != key_to_feature.get(v):
            peer_adj.setdefault(u, set()).add(v)
            peer_adj.setdefault(v, set()).add(u)

    tab_candidates: set[str] = set()
    if peer_adj:
        # Iteratively prune degree < 2 nodes so star-shaped Hub-and-Spoke never matches Tabbed.
        core_adj = {k: set(vs) for k, vs in peer_adj.items()}
        changed = True
        while changed:
            changed = False
            to_drop = [k for k, vs in core_adj.items() if len(vs) < 2]
            if to_drop:
                changed = True
                for k in to_drop:
                    for nb in core_adj.pop(k, set()):
                        if nb in core_adj:
                            core_adj[nb].discard(k)
        core_features = {key_to_feature[k] for k in core_adj}
        if len(core_features) >= 2:
            tab_candidates = set(core_adj.keys())
        elif len(features) == 2 and len({key_to_feature[k] for k in peer_adj}) == 2:
            non_peer_edges = [
                (edge.from_key, edge.to_key)
                for edge in cross_edges
                if (edge.from_key, edge.to_key) not in {(u, v) for u, vs in peer_adj.items() for v in vs}
            ]
            if not non_peer_edges:
                tab_candidates = set(peer_adj.keys())

    if tab_candidates:
        tab_screen_keys = sorted(tab_candidates, key=lambda k: screen_order.get(k, 0))
        layers = {f.index: 0 for f in features}
        return (
            "tabbed",
            [],
            tab_screen_keys,
            layers,
            is_multi_flow,
            f"Có {len(tab_screen_keys)} màn hình gốc đồng cấp chuyển tab qua lại trực tiếp.",
        )

    # 2. Linear: sequential forward feature chain (loop-back edges allowed).
    if (
        feat_adj_fwd
        and all(len(outs) <= 1 for outs in feat_adj_fwd.values())
        and all(len(ins) <= 1 for ins in feat_in_fwd.values())
    ):
        layers = {f.index: i for i, f in enumerate(features)}
        return (
            "linear",
            [],
            [],
            layers,
            is_multi_flow,
            "Luồng chính đi tuần tự giữa các tính năng (cho phép quay lại bước trước).",
        )

    # 3. Hub-and-Spoke: central screen(s) dispatching out to >= 2 independent spoke features.
    hub_candidates = [
        sc.key for sc in screens if len(screen_out_features.get(sc.key, set())) >= 2
    ]
    if hub_candidates:
        hub_feature_indices = {key_to_feature[k] for k in hub_candidates}
        spoke_feature_indices = {f.index for f in features} - hub_feature_indices
        spoke_to_spoke_fwd = sum(
            1
            for u, outs in feat_adj_fwd.items()
            if u not in hub_feature_indices
            for v in outs
            if v not in hub_feature_indices
        )
        if len(spoke_feature_indices) >= 2 and spoke_to_spoke_fwd == 0:
            layers = {
                f.index: (0 if f.index in hub_feature_indices else 1) for f in features
            }
            return (
                "hub_and_spoke",
                hub_candidates,
                [],
                layers,
                is_multi_flow,
                f"Có {len(hub_candidates)} màn hình trung tâm điều phối sang các tính năng nhánh.",
            )

    # 4. Hierarchical: multi-level forward branching DAG.
    dag_layers: dict[int, int] = {}
    for feat in sorted(features, key=lambda item: item.index):
        preds = feat_in_fwd.get(feat.index, set())
        dag_layers[feat.index] = max((dag_layers.get(p, 0) + 1 for p in preds), default=0)
    max_layer = max(dag_layers.values(), default=0)
    if max_layer >= 1 and len(fwd_pairs) >= len(back_pairs):
        return (
            "hierarchical",
            [],
            [],
            dag_layers,
            is_multi_flow,
            f"Luồng rẽ nhánh phân cấp qua {max_layer + 1} tầng tính năng.",
        )

    # 5. Network: fallback for complex multi-directional meshes.
    layers = {f.index: i for i, f in enumerate(features)}
    return (
        "network",
        [],
        [],
        layers,
        is_multi_flow,
        "Các tính năng liên kết chéo nhiều chiều tạo thành mạng lưới.",
    )


def build_project_prototype(
    project_id: str,
    session_entries: list[
        tuple[object, list[object], dict[str, int]]
        | tuple[object, list[object], dict[str, int], dict[str, list[str]]]
    ],
) -> ProjectPrototype:
    """Assemble ordered features, screens, and navigation edges for a project."""
    features: list[PrototypeFeature] = []
    screens: list[PrototypeScreen] = []
    by_session_screen: dict[tuple[str, str], str] = {}
    by_slug: dict[str, list[str]] = {}
    key_to_feature: dict[str, int] = {}
    key_to_pos: dict[str, int] = {}
    actions_by_key: dict[str, list[str]] = {}

    for entry in session_entries:
        session, raw_screens, contract_order = entry[0], entry[1], entry[2]
        contract_actions = entry[3] if len(entry) > 3 else {}
        if not raw_screens:
            continue
        sess_screens = [
            sc
            for _, sc in sorted(
                enumerate(raw_screens),
                key=lambda item: (contract_order.get(item[1].id, 10_000 + item[0]), item[0]),
            )
        ]
        f_idx = len(features) + 1
        sid = str(session.id)
        screen_keys: list[str] = []
        for pos, sc in enumerate(sess_screens):
            key = f"{sid}:{sc.id}"
            html = sc.html or ""
            gotos = _extract_gotos(html)
            states = _extract_states(html)
            screens.append(
                PrototypeScreen(
                    key=key,
                    id=sc.id,
                    name=sc.name,
                    session_id=sid,
                    session_title=session.title,
                    feature_index=f_idx,
                    platform=sc.platform,
                    width=sc.width,
                    version=sc.version,
                    gotos=gotos,
                    states=states,
                )
            )
            screen_keys.append(key)
            by_session_screen[(sid, sc.id)] = key
            by_slug.setdefault(sc.id, []).append(key)
            key_to_feature[key] = f_idx
            key_to_pos[key] = pos
            if isinstance(contract_actions, dict) and contract_actions.get(sc.id):
                actions_by_key[key] = contract_actions[sc.id]

        features.append(
            PrototypeFeature(
                index=f_idx,
                session_id=sid,
                title=session.title,
                screen_keys=screen_keys,
                entry_screen_key=screen_keys[0],
                exit_screen_key=screen_keys[-1],
            )
        )

    if actions_by_key and by_slug:
        slug_patterns = [
            (slug, re.compile(rf"(?<![A-Za-z0-9_-]){re.escape(slug)}(?![A-Za-z0-9_-])", re.I))
            for slug in by_slug
        ]
        for sc in screens:
            acts = actions_by_key.get(sc.key) or []
            if not acts:
                continue
            combined = "\n".join(acts)
            for slug, pat in slug_patterns:
                if slug == sc.id or slug in sc.gotos:
                    continue
                if pat.search(combined):
                    sc.gotos.append(slug)

    edges: list[PrototypeEdge] = []
    seen_edges: set[tuple[str, str, str]] = set()
    cross_feature_pairs: set[tuple[int, int]] = set()

    for sc in screens:
        for target_slug in sc.gotos:
            target_key = by_session_screen.get((sc.session_id, target_slug))
            if not target_key:
                candidates = by_slug.get(target_slug) or []
                target_key = candidates[0] if candidates else None
            if not target_key or target_key == sc.key:
                continue
            target_f = key_to_feature[target_key]
            kind: Literal["internal", "cross_feature"] = (
                "internal" if target_f == sc.feature_index else "cross_feature"
            )
            direction: Literal["forward", "back"] = (
                "back"
                if (kind == "internal" and key_to_pos[target_key] < key_to_pos[sc.key])
                or target_f < sc.feature_index
                else "forward"
            )
            edge_sig = (sc.key, target_key, kind)
            if edge_sig in seen_edges:
                continue
            seen_edges.add(edge_sig)
            edges.append(
                PrototypeEdge(
                    from_key=sc.key,
                    to_key=target_key,
                    kind=kind,
                    direction=direction,
                    label=target_slug,
                )
            )
            if kind == "cross_feature":
                cross_feature_pairs.add((sc.feature_index, target_f))

    (
        architecture,
        hub_screen_keys,
        tab_screen_keys,
        feature_layers,
        is_multi_flow,
        architecture_reason,
    ) = _classify_architecture(features, screens, edges)

    # Connect consecutive features ONLY for pure linear projects with no explicit cross-feature links.
    if architecture == "linear" and not cross_feature_pairs:
        for i in range(len(features) - 1):
            curr = features[i]
            nxt = features[i + 1]
            if not curr.exit_screen_key or not nxt.entry_screen_key:
                continue
            edges.append(
                PrototypeEdge(
                    from_key=curr.exit_screen_key,
                    to_key=nxt.entry_screen_key,
                    kind="handoff",
                    direction="forward",
                    label=f"Sang Feature {nxt.index}",
                )
            )

    return ProjectPrototype(
        project_id=project_id,
        start_screen_key=screens[0].key if screens else None,
        architecture=architecture,
        hub_screen_keys=hub_screen_keys,
        tab_screen_keys=tab_screen_keys,
        feature_layers=feature_layers,
        is_multi_flow=is_multi_flow,
        architecture_reason=architecture_reason,
        features=features,
        screens=screens,
        edges=edges,
    )


@router.get("/projects/{project_id}/prototype", response_model=ProjectPrototype)
async def get_project_prototype(request: Request, project_id: str) -> ProjectPrototype:
    store = request.app.state.store
    sessions = await store.list_sessions(project_id)
    sessions.sort(key=lambda s: s.created_at)
    screen_lists, run_lists = await asyncio.gather(
        asyncio.gather(*(store.list_screens(s.id, with_html=True) for s in sessions)),
        asyncio.gather(*(store.list_runs(s.id) for s in sessions)),
    )
    entries = [
        (s, scs, _extract_contract_order(runs), _extract_contract_actions(runs))
        for s, scs, runs in zip(sessions, screen_lists, run_lists)
    ]
    return build_project_prototype(project_id, entries)
