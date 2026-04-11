import { LuClock, LuCode, LuSettings, LuPlus } from "react-icons/lu";

interface IconStripProps {
  isHistoryOpen: boolean;
  isEditorOpen: boolean;
  isSettingsOpen: boolean;
  showHistory: boolean;
  showEditor: boolean;
  onToggleHistory: () => void;
  onToggleEditor: () => void;
  onLogoClick: () => void;
  onNewProject: () => void;
  onOpenSettings: () => void;
}

function IconStrip({
  isHistoryOpen,
  isEditorOpen,
  isSettingsOpen,
  showHistory,
  showEditor,
  onToggleHistory,
  onToggleEditor,
  onLogoClick,
  onNewProject,
  onOpenSettings,
}: IconStripProps) {
  return (
    <div className="flex w-full items-center justify-between border-b border-white/10 bg-white/70 px-3 py-2 backdrop-blur-xl dark:border-white/5 dark:bg-[#131b2b]/85 lg:h-full lg:w-16 lg:flex-col lg:items-center lg:gap-y-1 lg:border-b-0 lg:border-r lg:border-white/10 lg:px-0 lg:py-4 lg:dark:border-white/5">
      {/* Logo */}
      <button
        onClick={onLogoClick}
        className="rounded-lg p-2 transition-colors hover:bg-black/5 dark:hover:bg-white/5 lg:mb-2 lg:p-1"
      >
        <img
          src="/favicon/main.png"
          alt="Logo"
          className="w-5 h-5 dark:invert"
        />
      </button>

      <div className="flex min-w-0 items-center gap-1 lg:flex-col lg:gap-1 lg:contents">
        {/* Editor */}
        {showEditor && (
          <button
            onClick={onToggleEditor}
            className={`flex items-center justify-center rounded-lg p-2 transition-colors lg:flex-col lg:gap-1 lg:px-2 lg:py-1.5 ${
              isEditorOpen
                ? "text-[#222222] dark:text-[#e8ecff] bg-black/5 dark:bg-white/5"
                : "text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-[#e8ecff] hover:bg-black/5 dark:hover:bg-white/5"
            }`}
            title="Editor"
          >
            <LuCode className="w-[18px] h-[18px]" />
            <span className="hidden text-[10px] leading-none lg:block">Editor</span>
          </button>
        )}

        {/* Sessions */}
        {showHistory && (
          <button
            onClick={onToggleHistory}
            className={`flex items-center justify-center rounded-lg p-2 transition-colors lg:flex-col lg:gap-1 lg:px-2 lg:py-1.5 ${
              isHistoryOpen
                ? "text-[#222222] dark:text-[#e8ecff] bg-black/5 dark:bg-white/5"
                : "text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-[#e8ecff] hover:bg-black/5 dark:hover:bg-white/5"
            }`}
            title="Sessions"
          >
            <LuClock className="w-[18px] h-[18px]" />
            <span className="hidden text-[10px] leading-none lg:block">Sessions</span>
          </button>
        )}

        <button
          onClick={onNewProject}
          className="flex items-center justify-center rounded-lg p-2 transition-colors bg-[#155dfc]/10 text-[#155dfc] hover:bg-[#155dfc]/20 lg:flex-col lg:gap-1 lg:px-2 lg:py-1.5 dark:bg-[#155dfc]/20 dark:text-blue-300 dark:hover:bg-[#155dfc]/30"
          title="Start a new project"
        >
          <LuPlus className="w-[18px] h-[18px]" />
          <span className="hidden text-[10px] leading-none lg:block font-medium">New</span>
        </button>
      </div>

      {/* Spacer pushes settings to bottom */}
      <div className="hidden flex-1 lg:block" />

      {/* Settings */}
      <button
        onClick={onOpenSettings}
        className={`flex items-center justify-center rounded-lg p-2 transition-colors lg:flex-col lg:gap-1 lg:px-2 lg:py-1.5 ${
          isSettingsOpen
            ? "text-[#222222] dark:text-[#e8ecff] bg-black/5 dark:bg-white/5"
            : "text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-[#e8ecff] hover:bg-black/5 dark:hover:bg-white/5"
        }`}
        title="Settings"
      >
        <LuSettings className="w-[18px] h-[18px]" />
        <span className="hidden text-[10px] leading-none lg:block">Settings</span>
      </button>
    </div>
  );
}

export default IconStrip;
