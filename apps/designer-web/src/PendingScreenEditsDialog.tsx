import { FileEdit, X } from "lucide-react";
import type { PendingScreenEditProposal } from "./api";

export function PendingScreenEditsDialog({
    proposals,
    onClose,
    onOpenDesign,
}: {
    proposals: PendingScreenEditProposal[];
    onClose: () => void;
    onOpenDesign: (screenId?: string) => void;
}) {
    if (!proposals.length) return null;
    const screenNames = [...new Map(proposals.map((item) => [item.screen_id, item.screen_name])).entries()];
    const count = proposals.length;
    const summary = count === 1
        ? "Bạn còn 1 chỉnh sửa chưa áp dụng cho feature này. Vui lòng quay lại trang thiết kế để xem và áp dụng hoặc bỏ chỉnh sửa trước khi duyệt."
        : `Bạn còn ${count} chỉnh sửa chưa áp dụng cho feature này. Vui lòng quay lại trang thiết kế để xem và áp dụng hoặc bỏ các chỉnh sửa trước khi duyệt.`;

    return (
        <div
            className="designer-wiki-approval-backdrop"
            role="presentation"
            onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
            <section
                className="designer-wiki-approval pending-screen-edits-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="pending-screen-edits-title"
                aria-describedby="pending-screen-edits-description"
            >
                <header className="designer-wiki-approval-head">
                    <div>
                        <h2 id="pending-screen-edits-title">
                            Chỉnh sửa đang chờ áp dụng
                            <span className="pending-screen-edits-count">{count} chỉnh sửa</span>
                        </h2>
                        <p id="pending-screen-edits-description">{summary}</p>
                    </div>
                    <button type="button" aria-label="Đóng" onClick={onClose}><X size={18} /></button>
                </header>
                <div className="pending-screen-edits-list">
                    <strong>Màn hình có chỉnh sửa</strong>
                    {screenNames.map(([screenId, screenName]) => (
                        <div className="pending-screen-edits-row" key={screenId}>
                            <FileEdit size={15} />
                            <span>{screenName}</span>
                        </div>
                    ))}
                </div>
                <footer>
                    <span>Thiết kế chưa được duyệt. Hãy xử lý các chỉnh sửa đang chờ rồi thử lại.</span>
                    <div>
                        <button type="button" onClick={onClose}>Để sau</button>
                        <button
                            type="button"
                            className="confirm"
                            onClick={() => onOpenDesign(proposals[0]?.screen_id)}
                        >
                            Quay lại trang thiết kế
                        </button>
                    </div>
                </footer>
            </section>
        </div>
    );
}
