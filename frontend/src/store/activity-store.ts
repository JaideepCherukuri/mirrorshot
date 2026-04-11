import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ActivityEventType =
  | "thinking"
  | "assistant"
  | "toolStart"
  | "toolComplete"
  | "toolError"
  | "status"
  | "variantComplete"
  | "variantError";

export interface ActivityEvent {
  id: string;
  type: ActivityEventType;
  /** Display label for the event (tool name, status text, etc.) */
  label: string;
  /** Streaming text content (thinking tokens, assistant text) */
  content: string;
  /** Variant index this event belongs to */
  variantIndex: number;
  /** Timestamp when the event was first created */
  createdAt: number;
  /** Whether this event is still actively streaming */
  isStreaming: boolean;
}

interface ActivityStore {
  events: ActivityEvent[];
  /** Push a new event onto the feed */
  addEvent: (event: ActivityEvent) => void;
  /** Append content to an existing streaming event by id */
  appendContent: (id: string, content: string) => void;
  /** Mark an event as no longer streaming */
  finishEvent: (id: string, updates?: Partial<ActivityEvent>) => void;
  /** Clear all events (e.g., on new generation) */
  clearEvents: () => void;
}

export const useActivityStore = create<ActivityStore>()(
  persist(
    (set) => ({
      events: [],

      addEvent: (event) =>
        set((state) => ({
          events: state.events.some((existing) => existing.id === event.id)
            ? state.events.map((existing) =>
                existing.id === event.id ? { ...existing, ...event } : existing
              )
            : [...state.events, event],
        })),

      appendContent: (id, content) =>
        set((state) => ({
          events: state.events.map((e) =>
            e.id === id ? { ...e, content: e.content + content } : e
          ),
        })),

      finishEvent: (id, updates) =>
        set((state) => ({
          events: state.events.map((e) =>
            e.id === id ? { ...e, ...updates, isStreaming: false } : e
          ),
        })),

      clearEvents: () => set({ events: [] }),
    }),
    {
      name: "mirrorfast-activity-store",
      partialize: (state) => ({
        events: state.events,
      }),
    },
  ),
);
