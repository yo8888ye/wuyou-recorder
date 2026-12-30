// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string) => key,
	useI18n: () => ({ locale: "en", setLocale: () => undefined }),
}));

/** 只替掉动画本体：全部接线逻辑（截图 → 拿 shot → 渲染 overlay → 播完回调）照旧 */
vi.mock("./v4/AshDissolveOverlay", () => ({
	ASH_PAD: 300,
	AshDissolveOverlay: (props: { mode?: string; onDone: () => void }) => (
		// 打开时的聚拢与关闭时的化灰各有一层，靠 testid 分开，别在断言里混起来
		<button
			type="button"
			data-testid={props.mode === "gather" ? "gather-layer" : "ash-layer"}
			onClick={props.onDone}
		>
			ash
		</button>
	),
}));

import { ModalShell, useModalDismiss } from "./Modals";

/** 灰烬要看到弹窗被化成尘，所以卡片必须量出真实尺寸：jsdom 默认全是 0 */
const originalRect = HTMLElement.prototype.getBoundingClientRect;

function Card({ onClose, viaContext }: { onClose: () => void; viaContext: boolean }) {
	return (
		<ModalShell open onClose={onClose} title="t" subtitle="s">
			<p>body</p>
			{viaContext ? <ContextCancel /> : null}
		</ModalShell>
	);
}

/** 弹窗内部的"取消"按钮：走 ModalShell 提供的化灰出口，而不是自己调 onClose */
function ContextCancel() {
	const dismiss = useModalDismiss();
	return (
		<button type="button" onClick={() => dismiss?.()}>
			cancel
		</button>
	);
}

beforeEach(() => {
	HTMLElement.prototype.getBoundingClientRect = () =>
		({
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 400,
			width: 400,
			height: 300,
			bottom: 300,
			toJSON: () => ({}),
		}) as DOMRect;
	(window as unknown as { electronAPI?: unknown }).electronAPI = {
		captureRect: async () => "data:image/png;base64,AAAA",
	};
});

afterEach(() => {
	cleanup();
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	(window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
});

describe("弹窗的每一条关闭路径都走化灰", () => {
	it("点右上角 X 会开始化灰", async () => {
		const onClose = vi.fn();
		render(<Card onClose={onClose} viaContext={false} />);
		await act(async () => {
			fireEvent.click(screen.getByLabelText("actions.close"));
		});
		expect(await screen.findByTestId("ash-layer")).toBeInTheDocument();
		// 动画没播完之前不许真的关掉
		expect(onClose).not.toHaveBeenCalled();
	});

	it("弹窗内部的取消按钮通过 context 也走化灰（本次修复的重点）", async () => {
		const onClose = vi.fn();
		render(<Card onClose={onClose} viaContext />);
		await act(async () => {
			fireEvent.click(screen.getByText("cancel"));
		});
		expect(await screen.findByTestId("ash-layer")).toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("灰烬播完才关闭，且 closeWith 的后续动作先于 onClose 执行", async () => {
		const order: string[] = [];
		const onClose = vi.fn(() => order.push("close"));
		render(<Card onClose={onClose} viaContext={false} />);
		await act(async () => {
			fireEvent.click(screen.getByLabelText("actions.close"));
		});
		await act(async () => {
			fireEvent.click(await screen.findByTestId("ash-layer"));
		});
		expect(order).toEqual(["close"]);
	});

	it("closeWith 的业务动作在 onClose 之后不丢：先做动作、再关闭", async () => {
		const order: string[] = [];
		const onClose = vi.fn(() => order.push("close"));
		function SaveAndContinue() {
			const dismiss = useModalDismiss();
			return (
				<button type="button" onClick={() => dismiss?.(() => order.push("save-and-continue"))}>
					save
				</button>
			);
		}
		render(
			<ModalShell open onClose={onClose} title="t" subtitle="s">
				<p>body</p>
				<SaveAndContinue />
			</ModalShell>,
		);
		await act(async () => {
			fireEvent.click(screen.getByText("save"));
		});
		await act(async () => {
			fireEvent.click(await screen.findByTestId("ash-layer"));
		});
		expect(order).toEqual(["save-and-continue", "close"]);
	});

	it("拿不到截图时立刻关闭，不会把弹窗卡在界面上", async () => {
		const onClose = vi.fn();
		(window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
		render(<Card onClose={onClose} viaContext />);
		await act(async () => {
			fireEvent.click(screen.getByText("cancel"));
		});
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("ash-layer")).not.toBeInTheDocument();
	});
});
