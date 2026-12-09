"""Tests for row-aware `form-field-alignment` lint rule on mobile forms."""

from __future__ import annotations

import asyncio

import pytest

from app.render import Renderer

pytest.importorskip("playwright")


def _render_strict(fragment: str):
    async def go():
        renderer = Renderer(allow_network=False)
        try:
            return await renderer.render(
                fragment,
                width=390,
                screenshot=None,
                axe=False,
                strict_touch_targets=True,
            )
        finally:
            await renderer.close()

    return asyncio.run(go())


def _alignment_rules(result) -> list[dict]:
    return [f for f in result.findings if f.get("rule") == "form-field-alignment"]


def test_otp_row_with_full_width_inputs_passes() -> None:
    html = """
    <main class="p-4">
      <form class="space-y-4">
        <input type="text" placeholder="Email hoặc SĐT" class="w-full min-h-[48px] rounded-xl border border-slate-300 px-3" />
        <div class="grid grid-cols-6 gap-2">
          <input type="text" maxlength="1" class="w-full min-h-[52px] rounded-xl border border-slate-300 text-center" />
          <input type="text" maxlength="1" class="w-full min-h-[52px] rounded-xl border border-slate-300 text-center" />
          <input type="text" maxlength="1" class="w-full min-h-[52px] rounded-xl border border-slate-300 text-center" />
          <input type="text" maxlength="1" class="w-full min-h-[52px] rounded-xl border border-slate-300 text-center" />
          <input type="text" maxlength="1" class="w-full min-h-[52px] rounded-xl border border-slate-300 text-center" />
          <input type="text" maxlength="1" class="w-full min-h-[52px] rounded-xl border border-slate-300 text-center" />
        </div>
        <input type="password" placeholder="Mật khẩu mới" class="w-full min-h-[48px] rounded-xl border border-slate-300 px-3" />
      </form>
    </main>
    """
    assert _alignment_rules(_render_strict(html)) == []


def test_two_column_row_and_inline_button_row_pass() -> None:
    html = """
    <main class="p-4">
      <form class="space-y-4">
        <div class="flex gap-2">
          <input type="text" placeholder="Email" class="flex-1 min-w-0 min-h-[48px] rounded-xl border border-slate-300 px-3" />
          <button type="button" class="min-h-[48px] px-4 rounded-xl border border-slate-300">Gửi OTP</button>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <input type="text" placeholder="Từ ngày" class="w-full min-h-[48px] rounded-xl border border-slate-300 px-3" />
          <input type="text" placeholder="Đến ngày" class="w-full min-h-[48px] rounded-xl border border-slate-300 px-3" />
        </div>
        <input type="text" placeholder="Ghi chú" class="w-full min-h-[48px] rounded-xl border border-slate-300 px-3" />
      </form>
    </main>
    """
    assert _alignment_rules(_render_strict(html)) == []


def test_genuinely_misaligned_single_input_still_fails() -> None:
    html = """
    <main class="p-4">
      <form class="space-y-4">
        <input type="text" placeholder="Họ tên" class="w-full min-h-[48px] rounded-xl border border-slate-300 px-3" />
        <input type="text" placeholder="Lệch mép" class="w-48 min-h-[48px] rounded-xl border border-slate-300 px-3" />
      </form>
    </main>
    """
    assert len(_alignment_rules(_render_strict(html))) == 1
