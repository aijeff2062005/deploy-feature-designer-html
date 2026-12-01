"""Separate nearby parallel BPMN DI segments after ELK compacts the diagram."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from itertools import pairwise
from xml.etree import ElementTree as ET

_BPMNDI = "http://www.omg.org/spec/BPMN/20100524/DI"
_DC = "http://www.omg.org/spec/DD/20100524/DC"
_DI = "http://www.omg.org/spec/DD/20100524/DI"
_MODEL = "http://www.omg.org/spec/BPMN/20100524/MODEL"
_TRACK_GAP = 14
_DOCK_LENGTH = 20
_MAX_TRACKS = 4

Point = tuple[float, float]


@dataclass(frozen=True)
class Segment:
    axis: int
    track: float
    low: float
    high: float

    @classmethod
    def between(cls, start: Point, end: Point) -> Segment | None:
        for axis in (0, 1):
            if start[1 - axis] == end[1 - axis] and start[axis] != end[axis]:
                low, high = sorted((start[axis], end[axis]))
                return cls(axis, start[1 - axis], low, high)
        return None

    def overlap(self, other: Segment) -> float:
        if self.axis != other.axis or abs(self.track - other.track) >= _TRACK_GAP:
            return 0
        return max(0, min(self.high, other.high) - max(self.low, other.low))


def _segments(points: list[Point]) -> list[Segment]:
    return [segment for a, b in pairwise(points) if (segment := Segment.between(a, b))]


def _avoid_shapes(segment: Segment, obstacles: list[tuple[Point, Point]]) -> bool:
    axis = segment.axis
    return all(
        not (
            low[1 - axis] - 3 < segment.track < high[1 - axis] + 3
            and segment.high > low[axis] - 3 and segment.low < high[axis] + 3
        )
        for low, high in obstacles
    )


def _separate(
    points: list[Point], other_segments: list[Segment], obstacles: list[tuple[Point, Point]],
) -> list[Point]:
    routed = points[:1]
    for start, end in pairwise(points):
        segment = Segment.between(start, end)
        if segment is None or segment.high - segment.low <= 3 * _DOCK_LENGTH:
            routed.append(end)
            continue
        axis = segment.axis
        direction = 1 if end[axis] > start[axis] else -1
        a = start[axis] + direction * _DOCK_LENGTH
        b = end[axis] - direction * _DOCK_LENGTH

        def point(along: float, across: float) -> Point:
            return (along, across) if axis == 0 else (across, along)

        core = Segment(axis, segment.track, min(a, b), max(a, b))
        peers = [peer for peer in other_segments if peer.axis == axis and peer.high > core.low and peer.low < core.high]
        best_score = sum(core.overlap(peer) for peer in peers)
        best = [end]
        if best_score:
            for offset in range(1, _MAX_TRACKS + 1):
                for sign in (1, -1):
                    track = segment.track + sign * offset * _TRACK_GAP
                    moved = [point(a, segment.track), point(a, track), point(b, track), point(b, segment.track)]
                    rails = _segments(moved)
                    score = sum(rail.overlap(peer) for rail in rails for peer in other_segments)
                    if score < best_score and all(_avoid_shapes(rail, obstacles) for rail in rails):
                        best_score = score
                        best = [*moved, end]
                if best_score == 0:
                    break
        routed.extend(best)
    return routed


def separate_edge_tracks(xml: str) -> str:
    """Move crowded runs into free tracks while retaining every docking point."""
    root = ET.fromstring(xml)
    containers = {
        element.get("id") for kind in ("collaboration", "participant", "lane")
        for element in root.iter(f"{{{_MODEL}}}{kind}")
    }
    changed = False
    for plane in root.iter(f"{{{_BPMNDI}}}BPMNPlane"):
        obstacles = []
        for shape in plane.findall(f"{{{_BPMNDI}}}BPMNShape"):
            bounds = shape.find(f"{{{_DC}}}Bounds")
            if bounds is None or shape.get("bpmnElement") in containers:
                continue
            x, y, width, height = (float(bounds.attrib[key]) for key in ("x", "y", "width", "height"))
            obstacles.append(((x, y), (x + width, y + height)))
        routes: dict[ET.Element, list[Point]] = {}
        tracks: dict[ET.Element, list[Segment]] = defaultdict(list)
        for edge in plane.findall(f"{{{_BPMNDI}}}BPMNEdge"):
            points = [(float(p.attrib["x"]), float(p.attrib["y"])) for p in edge.findall(f"{{{_DI}}}waypoint")]
            if len(points) >= 2:
                routes[edge] = points
                tracks[edge] = _segments(points)
        for edge, points in routes.items():
            peers = [segment for other, runs in tracks.items() if other is not edge for segment in runs]
            routed = _separate(points, peers, obstacles)
            if routed == points:
                continue
            tracks[edge] = _segments(routed)
            for waypoint in edge.findall(f"{{{_DI}}}waypoint"):
                edge.remove(waypoint)
            for index, (x, y) in enumerate(routed):
                edge.insert(index, ET.Element(f"{{{_DI}}}waypoint", x=str(x), y=str(y)))
            changed = True
    if not changed:
        return xml
    for prefix, uri in (("bpmn", _MODEL), ("bpmndi", _BPMNDI), ("dc", _DC), ("di", _DI)):
        ET.register_namespace(prefix, uri)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True).decode() + "\n"
