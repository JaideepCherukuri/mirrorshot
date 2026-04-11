// Keep in sync with backend (prompts/types.py)
// Order here determines order in dropdown
export enum Stack {
  REACT_TAILWIND = "react_tailwind",
  HTML_TAILWIND = "html_tailwind",
  HTML_CSS = "html_css",
  VUE_TAILWIND = "vue_tailwind",
}

export const STACK_DESCRIPTIONS: {
  [key in Stack]: { components: string[]; inBeta: boolean };
} = {
  react_tailwind: { components: ["React", "Tailwind"], inBeta: false },
  html_tailwind: { components: ["HTML", "Tailwind"], inBeta: false },
  html_css: { components: ["HTML", "CSS"], inBeta: false },
  vue_tailwind: { components: ["Vue", "Tailwind"], inBeta: true },
};
