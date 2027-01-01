import assert from "node:assert/strict";

// Run with an authenticated Playwright page already displaying the local House UI.
// Temporary notices affect this browser document only; no server data is changed.
export async function checkHouseNoticeLayout(page) {
  const reports = [];
  const measure = () =>
    page.locator(".house-page").evaluate((element) => {
      const workspace = element.closest(".workspace"),
        detail = element.querySelector(".house-detail");
      const bounds = detail.getBoundingClientRect(),
        parent = detail.parentElement.getBoundingClientRect();
      const paddingBottom =
        parseFloat(getComputedStyle(workspace).paddingBottom) || 0;
      return {
        pageHeight: element.getBoundingClientRect().height,
        detailBottom: bounds.bottom,
        detailHeight: bounds.height,
        parentHeight: parent.height,
        availableBottom:
          workspace.getBoundingClientRect().bottom - paddingBottom,
        workspaceClient: workspace.clientHeight,
        workspaceScroll: workspace.scrollHeight,
        viewport: innerHeight,
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
      };
    });
  const verify = async (label) => {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    const dimensions = await measure();
    assert(
      dimensions.detailBottom <= dimensions.availableBottom + 1,
      `${label}: detail extends beyond available height`,
    );
    assert(
      dimensions.detailHeight <= dimensions.parentHeight + 1,
      `${label}: detail exceeds parent height`,
    );
    assert(
      dimensions.workspaceScroll <= dimensions.workspaceClient + 1,
      `${label}: outer workspace scrolls`,
    );
    assert(
      dimensions.documentWidth <= dimensions.viewportWidth + 1,
      `${label}: horizontal overflow`,
    );
    reports.push({ label, ...dimensions });
    return dimensions;
  };
  try {
    for (const viewport of [
      { width: 1366, height: 900 },
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
      { width: 390, height: 640 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(250);
      const initial = await verify(
        `${viewport.width}x${viewport.height}:initial`,
      );
      await page.locator(".house-page").evaluate((element) => {
        const notice = document.createElement("p");
        notice.dataset.houseLayoutTest = "notice";
        notice.className = "notice";
        notice.textContent = "插件同步提示（布局回归测试）";
        notice.style.height = "50px";
        element.before(notice);
      });
      const shown = await verify(`${viewport.width}x${viewport.height}:notice`);
      assert(
        shown.pageHeight < initial.pageHeight,
        "notice must reduce the available page height",
      );
      await page
        .locator('[data-house-layout-test="notice"]')
        .evaluate((notice) => {
          notice.style.height = "80px";
          notice.textContent += "：提示内容更新";
        });
      await verify(`${viewport.width}x${viewport.height}:notice-resized`);
      await page
        .locator('[data-house-layout-test="notice"]')
        .evaluate((notice) => notice.remove());
      const restored = await verify(
        `${viewport.width}x${viewport.height}:notice-closed`,
      );
      assert(
        Math.abs(restored.pageHeight - initial.pageHeight) <= 1,
        "closing the notice must restore page height",
      );
    }
    return reports;
  } finally {
    await page
      .locator("[data-house-layout-test]")
      .evaluateAll((elements) =>
        elements.forEach((element) => element.remove()),
      );
  }
}
