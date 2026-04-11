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
    <div className="flex min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-6 sm:px-6 lg:items-center lg:justify-center lg:px-10 lg:py-12">
      <div className="mx-auto flex w-full max-w-4xl flex-col items-center">
        <div className="mb-6 max-w-2xl text-center lg:mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-[#222222] dark:text-[#e8ecff] sm:text-4xl">
            What would you like to build?
          </h1>
          <p className="mt-3 text-sm text-gray-500 dark:text-gray-400 sm:text-base">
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
    </div>
  );
};

export default StartPane;
