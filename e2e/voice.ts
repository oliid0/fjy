import { selectMenu } from "./menu";

import type { Settings } from "../app/fcboard/settings";
import type { Page } from "@playwright/test";

export const voiceEndpoint = "https://voice-test.example/v1/responses";

type Input = {
  type?: string;
  role?: string;
  content?: string | { type: string; text?: string }[];
  output?: string;
};
type ModelRequest = {
  input: Input[];
  previous_response_id?: string;
  web_search_options?: Record<string, never>;
  tools?: { name?: string }[];
};
type ModelCommand = { name: string; args?: Record<string, unknown> };
type ModelDecision = {
  action?: string;
  commands?: ModelCommand[];
  text?: string;
};

const messageText = (content: Input["content"]) =>
  typeof content === "string"
    ? content
    : content?.map((part) => part.text || "").join("\n") || "";

/** Return the real receipts from the preceding tool calls of this model response. */
export const toolResults = (input: Input[]) =>
  input
    .filter(
      (item) =>
        item.type === "function_call_output" && typeof item.output === "string",
    )
    .map((item) => JSON.parse(item.output!));

/** Script model decisions over the actual Responses API used by the production client. */
export const routeModelResponses = (
  page: Page,
  endpoint: string,
  decide: (request: {
    request: ModelRequest;
    system: string;
    user: string;
  }) => unknown | Promise<unknown>,
) => {
  const contexts = new Map<string, { system: string; user: string }>();
  const chatEndpoint = endpoint.replace(/\/responses$/, "/chat/completions");
  return page.route(
    (url) => url.href === endpoint || url.href === chatEndpoint,
    async (route) => {
      const body = route.request().postDataJSON();
      const request: ModelRequest = body.messages
        ? { ...body, input: body.messages }
        : body;
      const context = contexts.get(request.previous_response_id || "") || {
        system: messageText(
          request.input.find(({ role }) => role === "system")?.content,
        ),
        user: messageText(
          request.input.filter(({ role }) => role === "user").at(-1)?.content,
        ),
      };
      const decision = await decide({ request, ...context });
      if (decision === undefined) {
        await route.fulfill({
          status: 500,
          json: { error: { message: "Test provider rejected the request" } },
        });
        return;
      }
      if (body.messages) {
        await route.fulfill({
          json: {
            choices: [
              {
                finish_reason: "stop",
                message: {
                  ...(body.web_search_options && {
                    annotations: [
                      {
                        type: "url_citation",
                        url_citation: {
                          title: "教材",
                          url: "https://www.moe.gov.cn/",
                        },
                      },
                    ],
                  }),
                  content:
                    typeof decision === "string"
                      ? decision
                      : JSON.stringify(decision),
                },
              },
            ],
          },
        });
        return;
      }
      const model = decision as ModelDecision;
      const outputText = (text: string) => ({
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text }],
      });
      const hasTools = request.tools?.some(
        ({ name }) => name === "board_command",
      );
      let output: unknown[];
      if (!hasTools) {
        output = [
          outputText(
            typeof decision === "string" ? decision : JSON.stringify(decision),
          ),
        ];
      } else if (model.action === "commands" && model.commands) {
        output = model.commands.map((command) => ({
          type: "function_call",
          name: "board_command",
          call_id: crypto.randomUUID(),
          arguments: JSON.stringify(command),
        }));
      } else if (model.action === "done") {
        output = [];
      } else if (model.action === "text" && typeof model.text === "string") {
        output = [outputText(model.text)];
      } else {
        throw new Error(
          "Expected an explicit tool or text decision for a Responses agent request",
        );
      }
      const id = crypto.randomUUID();
      contexts.set(id, context);
      await route.fulfill({ json: { id, status: "completed", output } });
    },
  );
};

/** Mock only ASR/TTS provider boundaries; run the actual conversational/task/board adapters. */
export const installVoice = async (
  page: Page,
  settings: Partial<Settings> = {},
) => {
  await page.addInitScript(
    ({ endpoint, settings }) => {
      localStorage.setItem(
        "fcboard-settings",
        JSON.stringify({
          endpoint,
          apiKey: "test-only",
          model: "test",
          speech: "system",
          autoMath: false,
          ...settings,
        }),
      );
      class Recognition {
        onresult?: (event: unknown) => void;
        start() {
          Reflect.set(window, "fcTestSpeechNext", (text: string) =>
            this.onresult?.({
              resultIndex: 0,
              results: [{ isFinal: true, 0: { transcript: text } }],
            }),
          );
        }
        stop() {
          Reflect.deleteProperty(window, "fcTestSpeechNext");
        }
      }
      Object.assign(window, { SpeechRecognition: Recognition });
      const spoken: string[] = [];
      Reflect.set(window, "fcTestSpeechOutput", spoken);
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: {
          cancel() {},
          getVoices: () => [],
          speak(utterance: SpeechSynthesisUtterance) {
            spoken.push(utterance.text);
            setTimeout(
              () => utterance.onend?.(new Event("end") as SpeechSynthesisEvent),
              20,
            );
          },
        },
      });
    },
    { endpoint: voiceEndpoint, settings },
  );
};
export const startVoice = (page: Page) => selectMenu(page, "语音指令");
export const say = async (page: Page, text: string) => {
  await page.waitForFunction(
    () => typeof Reflect.get(window, "fcTestSpeechNext") === "function",
  );
  await page.evaluate(
    (value) => Reflect.get(window, "fcTestSpeechNext")(value),
    text,
  );
};
