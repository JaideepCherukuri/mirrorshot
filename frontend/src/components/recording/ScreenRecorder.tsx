import { useRef, useState } from "react";
import { Button } from "../ui/button";
import { ScreenRecorderState } from "../../types";
import { blobToBase64DataUrl } from "./utils";
import fixWebmDuration from "webm-duration-fix";
import toast from "react-hot-toast";
import OutputSettingsSection from "../settings/OutputSettingsSection";
import { Stack } from "../../lib/stacks";

interface Props {
  screenRecorderState: ScreenRecorderState;
  setScreenRecorderState: (state: ScreenRecorderState) => void;
  generateCode: (
    referenceImages: string[],
    inputMode: "image" | "video"
  ) => void;
  stack: Stack;
  setStack: (stack: Stack) => void;
}

function getSupportedMimeType(): string {
  const types = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
    "video/mp4;codecs=avc1",
    "video/mp4",
  ];
  for (const type of types) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return "video/webm";
}

function ScreenRecorder({
  screenRecorderState,
  setScreenRecorderState,
  generateCode,
  stack,
  setStack,
}: Props) {
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(
    null
  );
  const [screenRecordingDataUrl, setScreenRecordingDataUrl] = useState<
    string | null
  >(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const startScreenRecording = async () => {
    // Don't pre-check — just try calling getDisplayMedia directly.
    // Feature detection can be wrong on mobile browsers.
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mediaDevices = navigator.mediaDevices as any;
      if (!mediaDevices || !mediaDevices.getDisplayMedia) {
        throw new DOMException(
          "getDisplayMedia is not available",
          "NotSupportedError"
        );
      }

      const stream: MediaStream = await mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });

      setMediaStream(stream);

      const mimeType = getSupportedMimeType();
      const recorder = new MediaRecorder(stream, { mimeType });
      setMediaRecorder(recorder);

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e: BlobEvent) => {
        if (e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = async () => {
        const rawBlob = new Blob(chunks, { type: mimeType });

        let finalBlob: Blob;
        if (mimeType.includes("webm")) {
          try {
            finalBlob = await fixWebmDuration(rawBlob);
          } catch {
            finalBlob = rawBlob;
          }
        } else {
          finalBlob = rawBlob;
        }

        const dataUrl = await blobToBase64DataUrl(finalBlob);
        setScreenRecordingDataUrl(dataUrl);
        setScreenRecorderState(ScreenRecorderState.FINISHED);
      };

      // Handle user stopping via system UI (Android "Stop sharing" button)
      stream.getVideoTracks()[0].onended = () => {
        if (recorder.state === "recording") {
          recorder.stop();
        }
        stream.getTracks().forEach((t) => t.stop());
        setMediaRecorder(null);
        setMediaStream(null);
      };

      recorder.start(1000);
      setScreenRecorderState(ScreenRecorderState.RECORDING);
    } catch (error: unknown) {
      const err = error as DOMException;
      if (err.name === "NotAllowedError") {
        toast.error(
          "Permission denied. Please allow screen sharing when prompted.",
          { duration: 5000 }
        );
      } else if (err.name === "NotSupportedError" || err.name === "NotFoundError") {
        // Screen recording truly not available — prompt upload
        toast.error(
          "Screen recording not available on this browser. Use \"Upload Recording\" instead.",
          { duration: 5000 }
        );
      } else {
        toast.error(
          "Could not start recording. Try \"Upload Recording\" instead.",
          { duration: 4000 }
        );
      }
    }
  };

  const stopScreenRecording = () => {
    if (mediaRecorder && mediaRecorder.state === "recording") {
      mediaRecorder.stop();
      setMediaRecorder(null);
    }

    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop());
      setMediaStream(null);
    }
  };

  const handleVideoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("video/")) {
      toast.error("Please select a video file.");
      return;
    }

    // 200MB limit
    if (file.size > 200 * 1024 * 1024) {
      toast.error("Video file is too large. Please use a shorter recording (under 200MB).");
      return;
    }

    try {
      const dataUrl = await blobToBase64DataUrl(file);
      setScreenRecordingDataUrl(dataUrl);
      setScreenRecorderState(ScreenRecorderState.FINISHED);
    } catch {
      toast.error("Failed to process video. Please try again.");
    }

    // Reset input so the same file can be re-selected
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const kickoffGeneration = () => {
    if (screenRecordingDataUrl) {
      generateCode([screenRecordingDataUrl], "video");
    } else {
      toast.error("Screen recording does not exist. Please try again.");
      throw new Error("No screen recording data url");
    }
  };

  return (
    <div className="flex items-center justify-center my-3">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={handleVideoUpload}
      />

      {screenRecorderState === ScreenRecorderState.INITIAL && (
        <div className="flex flex-col items-center gap-y-3">
          <div className="flex gap-x-3">
            <Button onClick={startScreenRecording}>Record Screen</Button>
            <Button
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              Upload Recording
            </Button>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 text-center max-w-xs">
            Record your screen directly, or upload a screen recording from your device.
          </p>
        </div>
      )}

      {screenRecorderState === ScreenRecorderState.RECORDING && (
        <div className="flex items-center flex-col gap-y-4">
          <div className="flex items-center mr-2 text-xl gap-x-1">
            <span className="block h-10 w-10 bg-red-600 rounded-full mr-1 animate-pulse"></span>
            <span>Recording...</span>
          </div>
          <Button onClick={stopScreenRecording}>Finish Recording</Button>
        </div>
      )}

      {screenRecorderState === ScreenRecorderState.FINISHED && (
        <div className="flex items-center flex-col gap-y-4 w-full max-w-md">
          <div className="flex items-center mr-2 text-xl gap-x-1">
            <span>Recording Captured.</span>
          </div>
          {screenRecordingDataUrl && (
            <video
              muted
              autoPlay
              loop
              playsInline
              className="w-full border border-gray-200 rounded-md"
              src={screenRecordingDataUrl}
            />
          )}
          <div className="w-full">
            <OutputSettingsSection stack={stack} setStack={setStack} />
          </div>
          <div className="flex gap-x-2 w-full">
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() =>
                setScreenRecorderState(ScreenRecorderState.INITIAL)
              }
            >
              Re-record
            </Button>
            <Button className="flex-1" onClick={kickoffGeneration}>
              Generate
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default ScreenRecorder;
