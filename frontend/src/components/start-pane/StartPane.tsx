import React from "react";
import { Settings } from "../../types";
import { Stack } from "../../lib/stacks";
import UnifiedInputPane from "../unified-input/UnifiedInputPane";

interface Props {
  doCreate: (
    images: string[],
    inputMode: "image" | "video",
    textPrompt?: string
  ) => void;
  doCreateFromText: (text: string) => void;
  importFromCode: (code: string, stack: Stack) => void;
  settings: Settings;
  setSettings: React.Dispatch<React.SetStateAction<Settings>>;
}

const StartPane: React.FC<Props> = ({
  doCreate,
  doCreateFromText,
  importFromCode,
  settings,
  setSettings,
}) => {
  return (
    <div className="flex flex-col justify-center items-center py-8 min-h-[80vh]">
      <div className="mb-8 text-center">
        <h1 className="text-3xl font-bold text-[#222222] dark:text-[#e8ecff] tracking-tight">
          What would you like to build?
        </h1>
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
          Upload a screenshot, enter a URL, or describe your idea
        </p>
      </div>
      <UnifiedInputPane
        doCreate={doCreate}
        doCreateFromText={doCreateFromText}
        importFromCode={importFromCode}
        settings={settings}
        setSettings={setSettings}
      />
    </div>
  );
};

export default StartPane;
