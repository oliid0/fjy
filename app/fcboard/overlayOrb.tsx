import { createRoot } from "react-dom/client";

import { VoiceOrb } from "./VoiceOrb";

type State = "paused" | "listening" | "thinking" | "speaking";
declare global {
  interface Window {
    VoiceWindow: {
      currentState(): State;
      toggle(): void;
      move(dx: number, dy: number, finished: boolean): void;
    };
    renderVoiceState?: (state: State) => void;
  }
}
const root = createRoot(document.getElementById("root")!);
window.renderVoiceState = (state) =>
  root.render(
    <VoiceOrb
      state={state}
      overlay={window.VoiceWindow}
      onStop={() => window.VoiceWindow.toggle()}
    />,
  );
window.renderVoiceState(window.VoiceWindow.currentState());
