import { useAppStore } from "../../store/app-store";
import { useProjectStore } from "../../store/project-store";
import { AppState } from "../../types";
import { Button } from "../ui/button";
import { useEffect, useRef, useState, useCallback } from "react";
import { LuMousePointerClick, LuRefreshCw, LuArrowUp, LuX } from "react-icons/lu";
import { toast } from "react-hot-toast";

import Variants from "../variants/Variants";
import UpdateImageUpload, { UpdateImagePreview } from "../UpdateImageUpload";
import AgentActivity from "../agent/AgentActivity";
import ActivityFeed from "./ActivityFeed";
import WorkingPulse from "../core/WorkingPulse";
import ImageLightbox from "../ImageLightbox";
import { Commit } from "../commits/types";
import { removeHighlight } from "../select-and-edit/utils";
import { CodeGenerationModel } from "../../lib/models";

interface SidebarProps {
  showSelectAndEditFeature: boolean;
  doUpdate: (instruction: string) => void;
  regenerate: () => void;
  cancelCodeGeneration: () => void;
  stopRemainingGenerations: () => void;
  onOpenVersions: () => void;
}

const MAX_UPDATE_IMAGES = 5;

function extractTagName(html: string): string {
  const match = html.match(/^<(\w+)/);
  return match ? match[1].toLowerCase() : "element";
}

function summarizeLatestChange(commit: Commit | null): string | null {
  if (!commit) return null;
  if (commit.type === "code_create") return "Imported existing code.";

  const text = commit.inputs.text.trim();
  if (text.length > 0) return text;

  if (commit.type === "ai_create") {
    return "Create";
  }

  if (commit.inputs.images.length > 1) {
    return `Updated with ${commit.inputs.images.length} reference images.`;
  }
  if (commit.inputs.images.length === 1) {
    return "Updated with one reference image.";
  }
  return "Updated code.";
}

function getSelectedElementTag(commit: Commit | null): string | null {
  if (!commit || commit.type === "code_create") return null;
  const html = commit.inputs.selectedElementHtml;
  if (!html) return null;
  return extractTagName(html);
}

function isSlowGeminiModel(model?: string): boolean {
  return (
    model === CodeGenerationModel.GEMINI_3_1_PRO_PREVIEW_HIGH ||
    model === CodeGenerationModel.GEMINI_3_1_PRO_PREVIEW_MEDIUM
  );
}

function Sidebar({
  showSelectAndEditFeature,
  doUpdate,
  regenerate,
  cancelCodeGeneration,
  stopRemainingGenerations,
  onOpenVersions,
}: SidebarProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const middlePaneRef = useRef<HTMLDivElement>(null);
  const [isErrorExpanded, setIsErrorExpanded] = useState(false);
  const [isPromptExpanded, setIsPromptExpanded] = useState(false);
  const [isPromptClamped, setIsPromptClamped] = useState(false);
  const promptTextRef = useRef<HTMLParagraphElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);

  const {
    appState,
    updateInstruction,
    setUpdateInstruction,
    updateImages,
    setUpdateImages,
    inSelectAndEditMode,
    toggleInSelectAndEditMode,
    selectedElement,
    setSelectedElement,
  } = useAppStore();

  // Helper function to convert file to data URL
  const fileToDataURL = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = (error) => reject(error);
      reader.readAsDataURL(file);
    });
  };

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);

      const files = Array.from(e.dataTransfer.files).filter(
        (file) => file.type === "image/png" || file.type === "image/jpeg"
      );

      if (files.length === 0) return;

      try {
        if (updateImages.length >= MAX_UPDATE_IMAGES) {
          toast.error(
            `You've reached the limit of ${MAX_UPDATE_IMAGES} reference images. Remove one to add another.`
          );
          return;
        }

        const remainingSlots = MAX_UPDATE_IMAGES - updateImages.length;
        let filesToAdd = files;
        if (filesToAdd.length > remainingSlots) {
          toast.error(
            `Only ${remainingSlots} more image${
              remainingSlots === 1 ? "" : "s"
            } will be added to stay within the ${MAX_UPDATE_IMAGES}-image limit.`
          );
          filesToAdd = filesToAdd.slice(0, remainingSlots);
        }

        const newImagePromises = filesToAdd.map((file) => fileToDataURL(file));
        const newImages = await Promise.all(newImagePromises);
        setUpdateImages([...updateImages, ...newImages]);
      } catch (error) {
        console.error("Error reading files:", error);
      }
    },
    [updateImages, setUpdateImages]
  );

  const {
    head,
    commits,
    latestCommitHash,
    setHead,
    updateSelectedVariantIndex,
  } = useProjectStore();

  const currentCommit = head ? commits[head] : null;
  const latestChangeSummary = summarizeLatestChange(currentCommit);
  const selectedElementTag = getSelectedElementTag(currentCommit);
  const latestChangeImages =
    currentCommit && currentCommit.type !== "code_create"
      ? currentCommit.inputs.images
      : [];
  const latestChangeVideos =
    currentCommit && currentCommit.type !== "code_create"
      ? currentCommit.inputs.videos ?? []
      : [];
  const selectedVariantIndex = currentCommit?.selectedVariantIndex ?? 0;
  const selectedVariant = currentCommit?.variants[selectedVariantIndex];
  const selectedVariantEvents = selectedVariant?.agentEvents ?? [];
  const completedVariantIndices =
    currentCommit?.variants.flatMap((variant, index) =>
      variant.status === "complete" ? [index] : []
    ) ?? [];
  const previewVariantIndices =
    currentCommit?.variants.flatMap((variant, index) =>
      variant.status === "generating" && variant.code.trim().length > 0
        ? [index]
        : []
    ) ?? [];
  const otherCompletedVariantIndex = completedVariantIndices.find(
    (index) => index !== selectedVariantIndex
  );
  const hasCompletedVariant = completedVariantIndices.length > 0;
  const hasPreviewVariant = previewVariantIndices.length > 0;
  const showWorkingIndicator =
    appState === AppState.CODING &&
    !hasCompletedVariant &&
    selectedVariantEvents.length === 0 &&
    head === latestCommitHash;
  const requestStartMs =
    selectedVariant?.requestStartedAt ??
    (currentCommit?.dateCreated
      ? new Date(currentCommit.dateCreated).getTime()
      : undefined);
  const elapsedSeconds = requestStartMs
    ? Math.max(1, Math.round((nowMs - requestStartMs) / 1000))
    : undefined;

  const isFirstGeneration = currentCommit?.type === "ai_create";
  const isViewingOlderVersion = head !== null && head !== latestCommitHash;

  // Compute version number for the current head
  const currentVersionNumber = (() => {
    if (!head) return null;
    const sorted = Object.values(commits).sort(
      (a, b) => new Date(a.dateCreated).getTime() - new Date(b.dateCreated).getTime()
    );
    const index = sorted.findIndex((c) => c.hash === head);
    return index !== -1 ? index + 1 : null;
  })();

  // Check if the currently selected variant is complete
  const isSelectedVariantComplete =
    head &&
    commits[head] &&
    commits[head].variants[commits[head].selectedVariantIndex].status ===
      "complete";

  // Check if the currently selected variant has an error
  const isSelectedVariantError =
    head &&
    commits[head] &&
    commits[head].variants[commits[head].selectedVariantIndex].status ===
      "error";

  // Get the error message from the selected variant
  const selectedVariantErrorMessage =
    head &&
    commits[head] &&
    commits[head].variants[commits[head].selectedVariantIndex].errorMessage;
  const selectedVariantHasPreview =
    selectedVariant?.status === "generating" &&
    Boolean(selectedVariant.code.trim().length > 0);

  // Auto-resize textarea to fit content
  const autoResize = useCallback(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = textarea.scrollHeight + "px";
    }
  }, []);

  // Focus on the update instruction textarea when a variant is complete
  useEffect(() => {
    if (
      (appState === AppState.CODE_READY || isSelectedVariantComplete) &&
      textareaRef.current
    ) {
      const el = textareaRef.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [appState, isSelectedVariantComplete]);

  // Focus the textarea when an element is selected in the preview
  useEffect(() => {
    if (selectedElement && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [selectedElement]);

  // Reset textarea height when instruction changes externally (e.g., cleared after submit)
  useEffect(() => {
    autoResize();
  }, [updateInstruction, autoResize]);

  // Reset error expanded state when variant changes
  useEffect(() => {
    setIsErrorExpanded(false);
  }, [head, commits[head || ""]?.selectedVariantIndex]);

  // Reset prompt expanded state when commit changes and detect clamping
  useEffect(() => {
    setIsPromptExpanded(false);
  }, [head]);

  useEffect(() => {
    const el = promptTextRef.current;
    if (el) {
      setIsPromptClamped(el.scrollHeight > el.clientHeight);
    } else {
      setIsPromptClamped(false);
    }
  }, [latestChangeSummary, isPromptExpanded]);

  useEffect(() => {
    if (!middlePaneRef.current) return;
    requestAnimationFrame(() => {
      if (!middlePaneRef.current) return;
      middlePaneRef.current.scrollTop = middlePaneRef.current.scrollHeight;
    });
  }, [head, selectedVariantIndex]);

  useEffect(() => {
    if (appState !== AppState.CODING) return;
    const intervalId = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(intervalId);
  }, [appState]);


  return (
    <div className="flex flex-col h-full">
      <div className="shrink-0 border-b border-white/10 dark:border-white/5 bg-white/40 dark:bg-[#131b2b]/40 backdrop-blur-lg px-4 py-2">
        <Variants />
      </div>

      {/* Scrollable content */}
      <div
        ref={middlePaneRef}
        className="flex-1 min-h-0 overflow-y-auto eigent-scrollbar px-6 pt-4"
      >
        {latestChangeSummary && (
          <div className="mb-4 flex flex-col items-end">
            <div className="inline-block max-w-[85%] rounded-2xl rounded-br-md bg-[#155dfc]/10 dark:bg-[#155dfc]/15 px-4 py-2.5 border border-[#155dfc]/10 dark:border-[#155dfc]/20">
              <p
                ref={promptTextRef}
                className={`text-[13px] text-[#222222] dark:text-[#f4f6ff] break-words whitespace-pre-wrap ${
                  !isPromptExpanded ? "line-clamp-[10]" : ""
                }`}
              >
                {latestChangeSummary}
              </p>
              {selectedElementTag && (
                <div className="mt-1.5 flex items-center gap-1.5">
                  <LuMousePointerClick className="w-3 h-3 text-[#155dfc]" />
                  <span className="text-[11px] text-[#155dfc] dark:text-blue-300">
                    Selected: <code className="font-mono text-[10px] bg-[#155dfc]/10 dark:bg-[#155dfc]/20 px-1 py-0.5 rounded">&lt;{selectedElementTag}&gt;</code>
                  </span>
                </div>
              )}
              {(isPromptClamped || isPromptExpanded) && (
                <div className="flex justify-end mt-1.5">
                  <button
                    onClick={() => setIsPromptExpanded(!isPromptExpanded)}
                    className="text-[11px] font-medium text-gray-600 bg-white/70 hover:bg-white dark:text-gray-300 dark:bg-white/5 dark:hover:bg-white/10 px-2 py-0.5 rounded-full transition-colors"
                  >
                    {isPromptExpanded ? "less" : "more"}
                  </button>
                </div>
              )}
            </div>
              {latestChangeImages.length > 0 && (
                <div className="mt-2 flex gap-2 flex-wrap justify-end">
                  {latestChangeImages.map((image, index) => (
                    <button
                      key={`${image.slice(0, 40)}-${index}`}
                      onClick={() => setLightboxImage(image)}
                      className="shrink-0 cursor-zoom-in rounded-xl border border-white/10 dark:border-white/5 bg-white/50 dark:bg-[#1b2435]/50 p-1 hover:border-[#155dfc]/30 dark:hover:border-[#155dfc]/30 transition-colors"
                    >
                      <img
                        src={image}
                        alt={`Reference ${index + 1}`}
                        className="h-24 w-24 object-contain"
                        loading="lazy"
                      />
                    </button>
                  ))}
                </div>
              )}
              {latestChangeVideos.length > 0 && (
                <div className="mt-2 space-y-2">
                  {latestChangeVideos.map((video, index) => (
                    <video
                      key={`${video.slice(0, 40)}-${index}`}
                      src={video}
                      className="w-full rounded-xl border border-white/10 dark:border-white/5"
                      controls
                      preload="metadata"
                    />
                  ))}
                </div>
              )}
          </div>
        )}

        {showWorkingIndicator && (
          <div className="working-indicator-bg mb-3 rounded-xl border border-[#9333ea]/20 dark:border-[#9333ea]/30 px-3 py-2 transition-all duration-500 backdrop-blur-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-[#f4f6ff]">
                <WorkingPulse />
                <span>Working...</span>
              </div>
              <div className="text-xs font-semibold text-[#222222] dark:text-[#e8ecff]">
                Time so far {elapsedSeconds ? `${elapsedSeconds}s` : "--"}
              </div>
            </div>
          </div>
        )}

        {appState === AppState.CODING && hasCompletedVariant && (
          <div className="mb-3 rounded-xl border border-emerald-200/60 bg-emerald-50/70 dark:border-emerald-800/50 dark:bg-emerald-900/15 px-3 py-3 text-sm text-emerald-900 dark:text-emerald-100 backdrop-blur-sm">
            <div className="font-medium">
              {selectedVariant?.status === "complete"
                ? `Option ${selectedVariantIndex + 1} is ready.`
                : `Option ${(otherCompletedVariantIndex ?? completedVariantIndices[0]) + 1} is ready while other variants are still running.`}
            </div>
            <div className="mt-1 text-xs text-emerald-800/80 dark:text-emerald-200/80">
              Stop the remaining generations to continue iterating from a finished option.
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {otherCompletedVariantIndex !== undefined &&
                selectedVariant?.status !== "complete" &&
                head && (
                  <button
                    onClick={() =>
                      updateSelectedVariantIndex(head, otherCompletedVariantIndex)
                    }
                    className="rounded-xl border border-emerald-300/70 bg-white/80 px-3 py-1.5 text-xs font-medium text-emerald-900 hover:bg-white dark:border-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-100 dark:hover:bg-emerald-950/50"
                  >
                    View option {otherCompletedVariantIndex + 1}
                  </button>
                )}
              <button
                onClick={stopRemainingGenerations}
                className="rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
              >
                Stop remaining generations
              </button>
            </div>
          </div>
        )}

        {appState === AppState.CODING &&
          !hasCompletedVariant &&
          selectedVariantHasPreview && (
            <div className="mb-3 rounded-xl border border-sky-200/60 bg-sky-50/70 dark:border-sky-800/50 dark:bg-sky-900/15 px-3 py-3 text-sm text-sky-900 dark:text-sky-100 backdrop-blur-sm">
              <div className="font-medium">
                Option {selectedVariantIndex + 1} preview is available.
              </div>
              <div className="mt-1 text-xs text-sky-800/80 dark:text-sky-200/80">
                The agent is still validating or refining this option, so it may still change before completion.
              </div>
              {hasPreviewVariant && (
                <div className="mt-2 text-xs text-sky-800/70 dark:text-sky-200/70">
                  Other options may also be building previews in parallel.
                </div>
              )}
            </div>
          )}

        {currentCommit?.type === "ai_create" &&
          appState === AppState.CODING &&
          head === latestCommitHash &&
          !isSelectedVariantComplete &&
          !isSelectedVariantError &&
          isSlowGeminiModel(selectedVariant?.model) && (
          <div className="mb-3 rounded-xl border border-amber-200/50 bg-amber-50/50 dark:border-amber-800/50 dark:bg-amber-900/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 backdrop-blur-sm">
            Slow, high quality model. May take 5-10 mins on some images/videos.
          </div>
        )}

        {isViewingOlderVersion && currentVersionNumber !== null ? (
          <div className="mb-4 flex flex-col items-center py-6">
            <p className="text-2xl font-semibold text-[#222222] dark:text-[#e8ecff]">
              Version {currentVersionNumber}
            </p>
            <p className="mt-1 text-sm text-gray-400 dark:text-gray-500">
              You are viewing an older version
            </p>
            <div className="mt-4 flex gap-2">
              <button
                onClick={onOpenVersions}
                className="rounded-xl border border-white/10 dark:border-white/5 px-4 py-2 text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              >
                All versions
              </button>
              <button
                onClick={() => latestCommitHash && setHead(latestCommitHash)}
                className="rounded-xl bg-[#155dfc] px-4 py-2 text-sm font-medium text-white hover:bg-[#155dfc]/90 transition-colors"
              >
                View latest
              </button>
            </div>
          </div>
        ) : (
          <AgentActivity />
        )}

        {/* Regenerate button for first generation.
            Scenarios:
            1) `appState === CODE_READY`: request fully ended and user can retry.
            2) `isSelectedVariantComplete`: selected option completed even if app state
               has not yet fully transitioned.
            3) `isSelectedVariantError`: selected option failed; keep retry visible so
               users can rerun create without losing uploaded inputs. */}
        {isFirstGeneration &&
          head === latestCommitHash &&
          (appState === AppState.CODE_READY ||
            isSelectedVariantComplete ||
            isSelectedVariantError) && (
          <div className="flex justify-end mb-3">
            <button
              onClick={regenerate}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-gray-600 dark:text-gray-300 border border-white/10 dark:border-white/5 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <LuRefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        )}

        {/* Streaming Activity Feed */}
        {appState === AppState.CODING && <ActivityFeed />}

        {/* Show cancel button when coding */}
        {appState === AppState.CODING &&
          !hasCompletedVariant &&
          !isSelectedVariantComplete && (
          <div className="flex w-full mt-2">
            <Button
              onClick={cancelCodeGeneration}
              className="w-full rounded-xl dark:text-[#f4f6ff] dark:bg-[#222d41] hover:dark:bg-[#222d41]/80"
            >
              Cancel All Generations
            </Button>
          </div>
        )}

        {/* Show error message when selected option has an error */}
        {isSelectedVariantError && (
          <div className="bg-[#e7000b]/5 dark:bg-[#e7000b]/10 border border-[#e7000b]/20 dark:border-[#e7000b]/30 rounded-xl p-3 mb-2">
            <div className="text-[#e7000b] dark:text-red-200 text-sm">
              <div className="font-medium mb-1">
                This option failed to generate because
              </div>
              {selectedVariantErrorMessage && (
                <div className="mb-2">
                  <div className="text-[#e7000b] dark:text-red-300 bg-[#e7000b]/5 dark:bg-[#e7000b]/10 border border-[#e7000b]/10 dark:border-[#e7000b]/20 rounded-lg px-2 py-1 text-xs font-mono break-words">
                    {selectedVariantErrorMessage.length > 200 && !isErrorExpanded
                      ? `${selectedVariantErrorMessage.slice(0, 200)}...`
                      : selectedVariantErrorMessage}
                  </div>
                  {selectedVariantErrorMessage.length > 200 && (
                    <button
                      onClick={() => setIsErrorExpanded(!isErrorExpanded)}
                      className="text-[#e7000b] dark:text-red-400 text-xs underline mt-1 hover:text-red-800 dark:hover:text-red-300"
                    >
                      {isErrorExpanded ? "Show less" : "Show more"}
                    </button>
                  )}
                </div>
              )}
              <div>
                {isFirstGeneration
                  ? "Click Retry to run the create request again."
                  : "Switch to another option above to make updates."}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Pinned bottom: prompt box + option selector */}
        {appState === AppState.CODE_READY &&
        !isSelectedVariantError && (
          <div
            className="shrink-0 border-t border-white/10 dark:border-white/5 bg-white/30 dark:bg-[#131b2b]/30 backdrop-blur-lg px-4 py-4"
            onDragEnter={() => setIsDragging(true)}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setIsDragging(false);
              }
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
          >
            {/* Select and edit indicator */}
            {inSelectAndEditMode && (
              <div className="mb-2">
                {selectedElement ? (
                  <div className="flex items-center justify-between rounded-xl border border-[#9333ea]/20 dark:border-[#9333ea]/30 bg-[#9333ea]/5 dark:bg-[#9333ea]/10 px-3 py-2 backdrop-blur-sm">
                    <div className="flex items-center gap-2 min-w-0">
                      <LuMousePointerClick className="w-3.5 h-3.5 text-[#9333ea] shrink-0" />
                      <span className="text-sm text-[#9333ea] dark:text-purple-300 truncate">
                        Selected: <code className="font-mono text-xs bg-[#9333ea]/10 dark:bg-[#9333ea]/20 px-1.5 py-0.5 rounded">&lt;{selectedElement.tagName.toLowerCase()}&gt;</code>
                      </span>
                    </div>
                    <button
                      onClick={() => {
                        removeHighlight(selectedElement);
                        setSelectedElement(null);
                      }}
                      className="shrink-0 ml-3 p-0.5 text-[#9333ea]/60 hover:text-[#9333ea] transition-colors"
                      title="Clear selection"
                    >
                      <LuX className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between rounded-xl border border-[#9333ea]/20 dark:border-[#9333ea]/30 bg-[#9333ea]/5 dark:bg-[#9333ea]/10 px-3 py-2 backdrop-blur-sm">
                    <div className="flex items-center gap-2">
                      <LuMousePointerClick className="w-3.5 h-3.5 text-[#9333ea] shrink-0" />
                      <span className="text-sm font-medium text-[#9333ea] dark:text-purple-300">Click an element to edit it</span>
                    </div>
                    <button
                      onClick={toggleInSelectAndEditMode}
                      className="shrink-0 ml-3 text-sm text-[#9333ea]/60 hover:text-[#9333ea] transition-colors"
                    >
                      Exit
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="relative w-full overflow-hidden rounded-2xl border border-[#155dfc]/20 dark:border-[#155dfc]/30 bg-white/50 dark:bg-[#1b2435]/50 backdrop-blur-lg transition-all focus-within:border-[#155dfc]/50 dark:focus-within:border-[#155dfc]/40 focus-within:shadow-[0_0_0_3px_rgba(21,93,252,0.1)]">
              <UpdateImagePreview
                updateImages={updateImages}
                setUpdateImages={setUpdateImages}
              />
              <textarea
                ref={textareaRef}
                placeholder={
                  inSelectAndEditMode && selectedElement
                    ? `Describe changes for the selected <${selectedElement.tagName.toLowerCase()}> element...`
                    : "Tell the AI what to change..."
                }
                onChange={(e) => {
                  setUpdateInstruction(e.target.value);
                  autoResize();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    doUpdate(updateInstruction);
                  }
                }}
                value={updateInstruction}
                data-testid="update-input"
                rows={1}
                className="max-h-40 w-full resize-none border-0 bg-transparent px-4 pt-4 pb-6 text-[15px] leading-6 text-[#222222] dark:text-[#f4f6ff] placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none"
              />
              <div className="flex items-center justify-between px-3 pb-3">
                <div className="flex items-center gap-1">
                  <UpdateImageUpload
                    updateImages={updateImages}
                    setUpdateImages={setUpdateImages}
                  />
                  {showSelectAndEditFeature && (
                    <button
                      onClick={toggleInSelectAndEditMode}
                      className={`rounded-lg p-2 transition-colors ${
                        inSelectAndEditMode
                          ? "bg-[#9333ea]/10 text-[#9333ea]"
                          : "text-gray-400 hover:bg-black/5 hover:text-gray-600 dark:text-gray-500 dark:hover:bg-white/5 dark:hover:text-gray-300"
                      }`}
                      title={inSelectAndEditMode ? "Exit selection mode" : "Select an element in the preview to target your edit"}
                    >
                      <LuMousePointerClick className="w-[18px] h-[18px]" />
                    </button>
                  )}
                </div>
                <button
                  onClick={() => doUpdate(updateInstruction)}
                  disabled={!updateInstruction.trim()}
                  className={`rounded-xl p-2 transition-colors update-btn ${
                    updateInstruction.trim()
                      ? "bg-[#155dfc] text-white hover:bg-[#155dfc]/90"
                      : "cursor-not-allowed bg-black/5 text-gray-400 dark:bg-white/5 dark:text-gray-500"
                  }`}
                  title="Send"
                >
                  <LuArrowUp className="w-[18px] h-[18px]" strokeWidth={2.5} />
                </button>
              </div>

              {isDragging && (
                <div className="absolute inset-0 bg-[#155dfc]/5 dark:bg-[#155dfc]/10 border-2 border-dashed border-[#155dfc]/30 rounded-2xl flex items-center justify-center pointer-events-none z-10 backdrop-blur-sm">
                  <p className="text-[#155dfc] font-medium">Drop images here</p>
                </div>
              )}
            </div>
          </div>
        )}

      <ImageLightbox
        image={lightboxImage}
        onClose={() => setLightboxImage(null)}
      />
    </div>
  );
}

export default Sidebar;
