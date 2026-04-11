import { useCallback, useEffect, useRef, useState } from "react";
import classNames from "classnames";
import useThrottle from "../../hooks/useThrottle";
import { useAppStore } from "../../store/app-store";
import { addHighlight, removeHighlight } from "../select-and-edit/utils";

interface Props {
  code: string;
  device: "mobile" | "desktop";
  onScaleChange?: (scale: number) => void;
  viewMode?: "fit" | "actual";
}

const MOBILE_VIEWPORT_WIDTH = 375;
export const DESKTOP_VIEWPORT_WIDTH = 1366;

function PreviewComponent({
  code,
  device,
  onScaleChange,
  viewMode,
}: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [contentHeight, setContentHeight] = useState(
    device === "desktop" ? 900 : 812,
  );
  const [scale, setScale] = useState(1);

  // Don't update code more often than every 200ms.
  const throttledCode = useThrottle(code, 200);

  // Select and edit functionality
  const [clickEvent, setClickEvent] = useState<MouseEvent | null>(null);
  const activeMode = viewMode ?? "fit";
  const handleIframeClick = useCallback((event: MouseEvent) => {
    setClickEvent(event);
  }, []);

  const handleIframeLinkClick = useCallback((event: MouseEvent) => {
    const target = (event.target as HTMLElement).closest("a");
    if (!target) return;
    const href = target.getAttribute("href");
    if (href && href.startsWith("#")) {
      event.preventDefault();
    }
  }, []);

  const {
    inSelectAndEditMode,
    selectedElement,
    setSelectedElement,
  } = useAppStore();

  const inSelectAndEditModeRef = useRef(inSelectAndEditMode);
  useEffect(() => {
    inSelectAndEditModeRef.current = inSelectAndEditMode;
  }, [inSelectAndEditMode]);

  // Handle click events to select elements
  useEffect(() => {
    if (!inSelectAndEditModeRef.current || !clickEvent) {
      return;
    }

    clickEvent.preventDefault();

    const targetElement = clickEvent.target as HTMLElement;
    if (!targetElement) return;

    // Remove highlight from previous element
    if (selectedElement) {
      removeHighlight(selectedElement);
    }

    // Highlight and store the new selected element
    addHighlight(targetElement);
    setSelectedElement(targetElement);
  }, [clickEvent, setSelectedElement]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clean up highlight when exiting select-and-edit mode
  useEffect(() => {
    if (!inSelectAndEditMode && selectedElement) {
      removeHighlight(selectedElement);
      setSelectedElement(null);
    }
  }, [inSelectAndEditMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply a fixed viewport per device and scale to fit the available pane.
  // Auto-resize iframe to content height to avoid blank white space.
  useEffect(() => {
    const iframe = iframeRef.current;
    const viewportWidth =
      device === "desktop" ? DESKTOP_VIEWPORT_WIDTH : MOBILE_VIEWPORT_WIDTH;

    const resizeToContent = () => {
      if (!iframe) return;
      try {
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (doc?.body) {
          const nextHeight = Math.max(
            device === "desktop" ? 720 : 640,
            doc.body.scrollHeight,
            doc.documentElement?.scrollHeight || 0,
          );
          if (nextHeight > 0) {
            setContentHeight(nextHeight);
          }
        }
      } catch {
        // Cross-origin — can't read content height, fallback handled below
      }
    };

    const updateScale = () => {
      const wrapper = wrapperRef.current;
      if (!wrapper || !iframe) return;

      const availableWidth = Math.max(
        0,
        wrapper.clientWidth - (device === "desktop" ? 32 : 24),
      );
      const nextScale =
        device === "desktop"
          ? activeMode === "fit"
            ? Math.min(1, availableWidth / viewportWidth)
            : 1
          : Math.min(1, availableWidth / viewportWidth);

      setScale(nextScale || 1);
      onScaleChange?.(nextScale || 1);
      resizeToContent();
    };

    // Resize on iframe content load
    const handleLoad = () => {
      resizeToContent();
      // Also watch for dynamic content changes
      try {
        const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
        if (doc?.body) {
          const observer = new MutationObserver(resizeToContent);
          observer.observe(doc.body, { childList: true, subtree: true, attributes: true });
        }
      } catch {}
    };

    iframe?.addEventListener("load", handleLoad);

    updateScale();

    window.addEventListener("resize", updateScale);
    const resizeObserver = new ResizeObserver(updateScale);
    if (wrapperRef.current) {
      resizeObserver.observe(wrapperRef.current);
    }
    return () => {
      iframe?.removeEventListener("load", handleLoad);
      window.removeEventListener("resize", updateScale);
      resizeObserver.disconnect();
    };
  }, [activeMode, device, onScaleChange]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const handleLoad = () => {
      const body = iframe.contentWindow?.document.body;
      if (!body) return;
      body.addEventListener("click", handleIframeClick);
      body.addEventListener("click", handleIframeLinkClick);
    };

    iframe.addEventListener("load", handleLoad);

    return () => {
      iframe.removeEventListener("load", handleLoad);
      const body = iframe.contentWindow?.document.body;
      if (body) {
        body.removeEventListener("click", handleIframeClick);
        body.removeEventListener("click", handleIframeLinkClick);
      }
    };
  }, [handleIframeClick, handleIframeLinkClick]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    if (iframe.srcdoc !== throttledCode) {
      iframe.srcdoc = throttledCode;
    }
  }, [throttledCode]);

  return (
    <div
      className={`relative flex min-h-0 min-w-0 flex-1 overflow-hidden ${
        device === "mobile" ? "bg-gray-100 dark:bg-zinc-900" : ""
      }`}
    >
      <div
        ref={wrapperRef}
        className={`min-h-0 min-w-0 flex-1 overflow-auto ${
          device === "mobile" ? "p-3 sm:p-4" : activeMode === "fit" ? "p-3 sm:p-4" : ""
        }`}
      >
        <div className="flex min-h-full min-w-full items-start justify-center">
          <div
            className="relative shrink-0 overflow-hidden rounded-[24px] border border-black/5 bg-white shadow-[0_12px_32px_rgba(15,23,42,0.12)] dark:border-white/10 dark:bg-[#111827]"
            style={{
              width:
                (device === "desktop" ? DESKTOP_VIEWPORT_WIDTH : MOBILE_VIEWPORT_WIDTH) *
                scale,
              height: contentHeight * scale,
            }}
          >
            <iframe
              id={`preview-${device}`}
              ref={iframeRef}
              title="Preview"
              className={classNames("border-0 bg-white", {
                "rounded-[24px]": device === "mobile",
              })}
              style={{
                width:
                  device === "desktop"
                    ? DESKTOP_VIEWPORT_WIDTH
                    : MOBILE_VIEWPORT_WIDTH,
                height: contentHeight,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
            ></iframe>
          </div>
        </div>
      </div>
    </div>
  );
}

export default PreviewComponent;
