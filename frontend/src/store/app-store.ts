import { create } from "zustand";
import { persist } from "zustand/middleware";
import { AppState } from "../types";

// Store for app-wide state
interface AppStore {
  appState: AppState;
  setAppState: (state: AppState) => void;

  // UI state
  updateInstruction: string;
  setUpdateInstruction: (instruction: string) => void;

  // Update images support (multiple images)
  updateImages: string[];
  setUpdateImages: (images: string[]) => void;

  inSelectAndEditMode: boolean;
  toggleInSelectAndEditMode: () => void;
  disableInSelectAndEditMode: () => void;

  selectedElement: HTMLElement | null;
  setSelectedElement: (element: HTMLElement | null) => void;
  clearSelectedElement: () => void;
}

export const useAppStore = create<AppStore>()(
  persist(
    (set) => ({
      appState: AppState.INITIAL,
      setAppState: (state: AppState) => set({ appState: state }),

      updateInstruction: "",
      setUpdateInstruction: (instruction: string) =>
        set({ updateInstruction: instruction }),

      updateImages: [],
      setUpdateImages: (images: string[]) => set({ updateImages: images }),

      inSelectAndEditMode: false,
      toggleInSelectAndEditMode: () =>
        set((state) => ({ inSelectAndEditMode: !state.inSelectAndEditMode })),
      disableInSelectAndEditMode: () => set({ inSelectAndEditMode: false }),

      selectedElement: null,
      setSelectedElement: (element: HTMLElement | null) =>
        set({ selectedElement: element }),
      clearSelectedElement: () => set({ selectedElement: null }),
    }),
    {
      name: "mirrorfast-app-store",
      partialize: (state) => ({
        appState: state.appState,
        updateInstruction: state.updateInstruction,
        updateImages: state.updateImages,
        inSelectAndEditMode: state.inSelectAndEditMode,
      }),
    },
  ),
);
