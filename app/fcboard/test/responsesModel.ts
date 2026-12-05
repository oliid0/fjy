import * as ai from "../ai";
import * as transport from "../aiTransport";
import { currentSettings } from "../settings";
import { jsonTextPrefix } from "../streamingText";

import type { Message } from "../ai";

type Item = Record<string, any>;

/** A stateful Responses provider double. Only model decisions are scripted;
 * requests, native tool calls, IDs, streamed events and real app actions stay real.
 */
export const installResponsesModelFixture = () => {
  const original = transport.postAI;
  const history = new Map<string, Item[]>();
  vi.spyOn(transport, "postAI").mockImplementation(
    async (url, key, body, signal, chunk) => {
      if (
        !Array.isArray(body.tools) ||
        !body.tools.some((tool) => tool?.name === "board_command")
      ) {
        return original(url, key, body, signal, chunk);
      }
      if (!vi.isMockFunction(ai.chat)) {
        throw new Error("Script a model decision for this Responses test");
      }
      const input = [
        ...(history.get(String(body.previous_response_id)) || []),
        ...(body.input as Item[]),
      ];
      const calls = new Map(
        input
          .filter((item) => item.type === "function_call")
          .map((item) => [item.call_id, item]),
      );
      const messages = input.map((item): Message => {
        if (item.type === "function_call_output") {
          const call = calls.get(item.call_id);
          let value: unknown;
          try {
            value = JSON.parse(item.output);
          } catch {
            value = item.output;
          }
          return {
            role: "user",
            content: `The following is tool output and current state, supplied as evidence.\n${JSON.stringify(
              {
                tools: [{ name: call?.name, ...(value as object) }],
                canvas: {},
              },
            )}`,
          };
        }
        if (item.type === "function_call") {
          return { role: "assistant", content: JSON.stringify(item) };
        }
        return {
          role: item.role || "assistant",
          content:
            typeof item.content === "string"
              ? item.content
              : (item.content || []).map((part: Item) =>
                  part.type === "input_image"
                    ? { type: "image_url", image_url: { url: part.image_url } }
                    : { type: "text", text: part.text || "" },
                ),
        };
      });
      let rawPreview = "";
      let preview = "";
      const event = (value: object) =>
        chunk(`data: ${JSON.stringify(value)}\n\n`);
      const result = await ai.chat(
        messages,
        signal,
        { ...currentSettings(), model: String(body.model) },
        {
          maxTokens: Number(body.max_output_tokens),
          onDelta: (delta) => {
            rawPreview += delta;
            const text = jsonTextPrefix(rawPreview);
            if (text !== undefined && text.startsWith(preview)) {
              event({
                type: "response.output_text.delta",
                delta: text.slice(preview.length),
              });
              preview = text;
            }
          },
        },
      );
      let value: any;
      try {
        value = JSON.parse(result);
      } catch {
        value = undefined;
      }
      const output: Item[] =
        value?.action === "commands"
          ? value.commands.map((command: object) => ({
              type: "function_call",
              name: "board_command",
              call_id: crypto.randomUUID(),
              arguments: JSON.stringify(command),
            }))
          : value?.action === "observe"
          ? [
              {
                type: "function_call",
                name: "observe_visible_board",
                call_id: crypto.randomUUID(),
                arguments: "{}",
              },
            ]
          : value?.action === "done"
          ? []
          : [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: value?.action === "text" ? value.text : result,
                  },
                ],
              },
            ];
      const id = crypto.randomUUID();
      for (const [index, item] of output.entries()) {
        if (item.type === "function_call") {
          event({
            type: "response.output_item.added",
            output_index: index,
            item: { ...item, arguments: "" },
          });
          event({
            type: "response.function_call_arguments.done",
            output_index: index,
            arguments: item.arguments,
          });
          event({
            type: "response.output_item.done",
            output_index: index,
            item,
          });
        }
      }
      history.set(id, [...input, ...output]);
      event({
        type: "response.completed",
        response: { id, status: "completed", output },
      });
      return { status: 200, stream: true, data: "" };
    },
  );
};
