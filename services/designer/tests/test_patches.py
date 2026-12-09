import json

from app.workflow.designer import _extract_screen_edit_elements
from app.workflow.patches import apply_reply, extract_html

HTML = '<main class="p-6">\n  <h1 class="text-xl">Đăng nhập</h1>\n  <button class="bg-primary">Gửi</button>\n</main>'


def test_extract_html_drops_fences_and_prose():
    assert extract_html("Here it is:\n```html\n<div>Hi</div>\n```") == "<div>Hi</div>"
    assert extract_html("<section>x</section>\nDone.") == "<section>x</section>"


def test_extract_html_ignores_tags_mentioned_in_prose():
    reply = "I will fix the `<button>` labels and the `<aside>` drawer.\n```html\n<main><p>ok</p></main>\n```"
    assert extract_html(reply) == "<main><p>ok</p></main>"
    unfenced = "Fix `<td>` widths, then:\n<main>\n  <p>ok</p>\n</main>"
    assert extract_html(unfenced) == "<main>\n  <p>ok</p>\n</main>"


def test_ok_reply():
    edit = apply_reply(HTML, "OK")
    assert edit.ok and edit.html == HTML and not edit.applied


def test_search_replace_blocks_apply_exactly_and_with_loose_whitespace():
    reply = (
        "<<<<<<< SEARCH\n<h1 class=\"text-xl\">Đăng nhập</h1>\n=======\n<h1 class=\"text-3xl font-heading\">Đăng nhập</h1>\n>>>>>>> REPLACE\n"
        "<<<<<<< SEARCH\n<button   class=\"bg-primary\">Gửi</button>\n=======\n<button class=\"bg-primary h-12\">Gửi</button>\n>>>>>>> REPLACE"
    )
    edit = apply_reply(HTML, reply)
    assert edit.applied == 2 and not edit.failed
    assert 'text-3xl font-heading' in edit.html and 'h-12' in edit.html


def test_unknown_snippet_is_reported():
    edit = apply_reply(HTML, "<<<<<<< SEARCH\n<p>nope</p>\n=======\n<p>x</p>\n>>>>>>> REPLACE")
    assert edit.applied == 0 and edit.failed and edit.html == HTML


def test_full_rewrite_reply():
    new = "<main>" + "<p>đoạn văn</p>" * 30 + "</main>"
    edit = apply_reply(HTML, new)
    assert edit.rewrite and edit.html == new


def test_canvas_edit_reads_json_selection_and_only_passes_user_instruction():
    selection = {
        "screen_id": "account",
        "screen_name": "Tài khoản",
        "runtime_id": "e12",
        "tag": "button",
        "text": "Đăng xuất",
        "html": '<button>\n\n<i data-lucide="log-out"></i>Đăng xuất</button>',
    }
    prompt = (
        "[[DESIGNER_TARGET_ELEMENTS]]\n"
        + json.dumps([selection], ensure_ascii=False)
        + "\n[[/DESIGNER_TARGET_ELEMENTS]]\nẩn phần này đi"
    )
    assert _extract_screen_edit_elements(prompt) == ("ẩn phần này đi", [selection])


def test_canvas_edit_recovers_legacy_svg_selection():
    prompt = (
        "[Phần tử được chọn để chỉnh sửa]\n"
        '- <svg> "Đăng xuất" (id=e13, screen=Tài khoản): <svg data-lucide="log-out">\n'
        '  <path d="m1 2 3 4"></path></svg>\n\n'
        "ẩn phần này đi"
    )
    instruction, selected = _extract_screen_edit_elements(prompt)
    assert instruction == "ẩn phần này đi"
    assert selected == [{
        "screen_id": "",
        "screen_name": "Tài khoản",
        "runtime_id": "e13",
        "tag": "svg",
        "text": "Đăng xuất",
        "html": '<svg data-lucide="log-out">\n  <path d="m1 2 3 4"></path></svg>',
    }]


def test_targeted_edit_layout_drift_requires_selected_targets():
    from app.workflow.designer import _targeted_edit_layout_drift

    before = {
        "viewportWidth": 390,
        "viewportHeight": 844,
        "elements": [
            {"key": "btn-cancel", "text": "Yêu cầu hủy phòng & Hoàn tiền", "left": 16, "top": 726, "width": 358, "height": 48},
            {"key": "title", "text": "Chi tiết phiếu đặt phòng", "left": 16, "top": 20, "width": 200, "height": 28},
        ],
    }
    after = {
        "viewportWidth": 390,
        "viewportHeight": 844,
        "elements": [
            {"key": "btn-cancel", "text": "Yêu cầu hủy phòng & Hoàn tiền", "left": 16, "top": 832, "width": 358, "height": 48},
            {"key": "title", "text": "Chi tiết phiếu đặt phòng", "left": 16, "top": 20, "width": 200, "height": 28},
        ],
    }

    # Text-only screen edit (no selected element): moving the requested button is allowed.
    assert _targeted_edit_layout_drift(before, after, []) == []

    # Selected element edit: moving the selected button is allowed, while moving untargeted title is flagged.
    assert _targeted_edit_layout_drift(before, after, [{"text": "Yêu cầu hủy phòng & Hoàn tiền"}]) == []
    drifted = _targeted_edit_layout_drift(before, after, [{"text": "Chi tiết phiếu đặt phòng"}])
    assert len(drifted) == 1
    assert drifted[0]["text"] == "Yêu cầu hủy phòng & Hoàn tiền"
