import { useEffect, useRef, useState } from "react";
import {
  useActivityStore,
  ActivityEvent,
  ActivityEventType,
} from "../../store/activity-store";
import {
  BsLightbulb,
  BsChatDots,
  BsGear,
  BsCheckCircle,
  BsXCircle,
  BsInfoCircle,
  BsChevronDown,
  BsChevronRight,
} from "react-icons/bs";

/* ------------------------------------------------------------------ */
/*  Icon helpers                                                       */
/* ------------------------------------------------------------------ */

function EventIcon({ type }: { type: ActivityEventType }) {
  switch (type) {
    case "thinking":
      return <BsLightbulb className="text-[#9333ea]" />;
    case "assistant":
      return <BsChatDots className="text-[#155dfc]" />;
    case "toolStart":
      return (
        <span className="inline-block animate-spin-slow text-amber-500 dark:text-amber-400">
          <BsGear />
        </span>
      );
    case "toolComplete":
      return (
        <BsCheckCircle className="text-[#00a63e]" />
      );
    case "toolError":
      return <BsXCircle className="text-[#e7000b]" />;
    case "status":
      return (
        <BsInfoCircle className="text-gray-400 dark:text-gray-500" />
      );
    case "variantComplete":
      return (
        <BsCheckCircle className="text-[#00a63e]" />
      );
    case "variantError":
      return <BsXCircle className="text-[#e7000b]" />;
    default:
      return (
        <BsInfoCircle className="text-gray-400 dark:text-gray-500" />
      );
  }
}

/* ------------------------------------------------------------------ */
/*  Pulsing indicator for streaming events                             */
/* ------------------------------------------------------------------ */

function PulsingDot() {
  return (
    <span className="relative flex h-2 w-2">
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#9333ea] opacity-75" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-[#9333ea]" />
    </span>
  );
}

/* ------------------------------------------------------------------ */
/*  Streaming cursor                                                   */
/* ------------------------------------------------------------------ */

function StreamingCursor() {
  return <span className="streaming-cursor bg-[#9333ea]" />;
}

/* ------------------------------------------------------------------ */
/*  Single activity row                                                */
/* ------------------------------------------------------------------ */

function ActivityRow({ event }: { event: ActivityEvent }) {
  const [expanded, setExpanded] = useState(false);
  const hasContent = event.content.length > 0;
  const isThinking = event.type === "thinking";
  const isAssistant = event.type === "assistant";
  const isTool = event.type === "toolStart" || event.type === "toolComplete" || event.type === "toolError";
  const isCollapsible = isThinking && hasContent;

  return (
    <div className="activity-feed-item">
      <div
        className={`flex items-start gap-2 rounded-lg px-3 py-2 transition-colors ${
          isCollapsible
            ? "cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
            : ""
        } ${
          event.isStreaming
            ? "border border-white/10 dark:border-white/5 bg-white/40 dark:bg-[#1b2435]/40"
            : ""
        }`}
        onClick={isCollapsible ? () => setExpanded((p) => !p) : undefined}
      >
        {/* Icon */}
        <div className="mt-0.5 shrink-0 w-4 h-4 flex items-center justify-center text-sm">
          <EventIcon type={event.type} />
        </div>

        {/* Label + streaming indicator */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            {event.isStreaming && <PulsingDot />}
            <span
              className={`text-xs leading-5 ${
                event.isStreaming
                  ? "text-[#222222] dark:text-[#e8ecff] font-medium"
                  : "text-gray-600 dark:text-gray-400"
              }`}
            >
              {event.label}
            </span>
            {event.isStreaming && isThinking && <StreamingCursor />}
          </div>

          {/* Inline content for assistant/tool messages */}
          {(isAssistant || isTool) && hasContent && (
            <div className="mt-0.5">
              <p className="text-xs text-gray-600 dark:text-gray-400 whitespace-pre-wrap break-words line-clamp-3">
                {event.content}
              </p>
              {event.isStreaming && <StreamingCursor />}
            </div>
          )}
        </div>

        {/* Expand toggle for thinking */}
        {isCollapsible && (
          <div className="mt-0.5 shrink-0 text-gray-400 dark:text-gray-500 text-[10px]">
            {expanded ? <BsChevronDown /> : <BsChevronRight />}
          </div>
        )}
      </div>

      {/* Collapsible thinking content */}
      {isCollapsible && expanded && (
        <div className="ml-6 mb-1.5 rounded-lg bg-[#9333ea]/5 dark:bg-[#9333ea]/10 border border-[#9333ea]/10 dark:border-[#9333ea]/20 px-3 py-2">
          <p className="text-xs text-[#9333ea] dark:text-purple-200 whitespace-pre-wrap break-words leading-relaxed">
            {event.content}
          </p>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Progress bar                                                       */
/* ------------------------------------------------------------------ */

function ProgressBar() {
  return (
    <div className="h-[2px] w-full overflow-hidden rounded-full bg-[#9333ea]/10">
      <div
        className="h-full rounded-full bg-gradient-to-r from-[#9333ea] to-[#155dfc] animate-pulse"
        style={{ width: "100%" }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main ActivityFeed component                                        */
/* ------------------------------------------------------------------ */

function ActivityFeed() {
  const events = useActivityStore((s) => s.events);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasStreamingEvents = events.some((e) => e.isStreaming);

  // Auto-scroll to bottom when new events arrive
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Only auto-scroll if the user hasn't scrolled up significantly
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (isNearBottom) {
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
      });
    }
  }, [events]);

  if (events.length === 0) return null;

  return (
    <div className="mt-3">
      {/* Progress bar at top while streaming */}
      {hasStreamingEvents && <ProgressBar />}

      <div className="flex items-center gap-1.5 px-1 mb-2 mt-2">
        <div className="h-px flex-1 bg-white/10 dark:bg-white/5" />
        <span className="text-[10px] font-medium uppercase tracking-wider text-gray-400 dark:text-gray-500">
          Activity
        </span>
        <div className="h-px flex-1 bg-white/10 dark:bg-white/5" />
      </div>

      {/* Container with glass morphism */}
      <div
        ref={scrollRef}
        className="max-h-48 overflow-y-auto eigent-scrollbar rounded-xl bg-white/30 dark:bg-[#1b2435]/30 backdrop-blur-[5px] border border-white/10 dark:border-white/5 space-y-0.5 p-1"
      >
        {events.map((event) => (
          <ActivityRow key={event.id} event={event} />
        ))}
      </div>
    </div>
  );
}

export default ActivityFeed;
