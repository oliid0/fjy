import { Capacitor } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { Classroom } from "./native";

/** Abort the caller immediately, even while the native cancellation callback is pending. */
const abortable = <T>(request: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const abort = () =>
      reject(signal.reason || new DOMException("Cancelled", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
    }
    void request
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });

export class AIResponseLimitError extends Error {
  constructor() {
    super(
      t(
        "fcboard.the_ai_reply_reached_its_length_limit_narrow_your_question_and_try_again",
      ),
    );
  }
}

export class AIRequestTimeoutError extends Error {
  constructor() {
    super(
      t(
        "fcboard.ai_request_timed_out_check_your_connection_or_try_again_later",
      ),
    );
  }
}

export const readAIResult = (
  data: string,
  protocol: "responses" | "chat" = "responses",
  finalMessageOnly = false,
): string => {
  let value;
  try {
    value = JSON.parse(data);
  } catch {
    throw new Error(
      t("fcboard.the_ai_endpoint_returned_invalid_json_check_its_address"),
    );
  }
  if (!value || value.error || value.status === "failed") {
    throw new Error(value?.error?.message || t("fcboard.ai_request_failed"));
  }
  const choice = protocol === "chat" ? value.choices?.[0] : undefined;
  if (value.status === "incomplete" || choice?.finish_reason === "length") {
    throw new AIResponseLimitError();
  }
  const content = choice?.message?.content;
  const messages = Array.isArray(value.output)
    ? value.output.filter((item: { type: string }) => item.type === "message")
    : undefined;
  const result =
    protocol === "chat"
      ? choice?.finish_reason === "stop" &&
        (Array.isArray(content)
          ? content
              .filter(
                (part) =>
                  part?.type === "text" && typeof part.text === "string",
              )
              .map((part) => part.text)
              .join("")
          : content)
      : (finalMessageOnly ? messages?.slice(-1) : messages)
          ?.flatMap(
            (item: { content?: { type: string; text: string }[] }) =>
              item.content || [],
          )
          .filter(
            (part: { type: string; text?: unknown }) =>
              part.type === "output_text" && typeof part.text === "string",
          )
          .map((part: { text: string }) => part.text)
          .join("\n");
  if (typeof result !== "string" || !result.trim()) {
    throw new Error(
      t(
        "fcboard.ai_returned_no_content_check_that_the_model_supports_this_task",
      ),
    );
  }
  return result;
};

/** SSE frames can span arbitrary network chunks (including CRLF and UTF-8). */
export class ResponsesEventStream {
  private pending = "";
  private data: string[] = [];
  private frameLength = 0;
  constructor(private receive: (packet: any) => void) {}

  push(chunk: string) {
    this.pending += chunk;
    if (this.pending.length > 4_000_000) {
      throw new Error(
        t("fcboard.the_ai_reply_is_too_large_narrow_your_question"),
      );
    }
    let match;
    while ((match = /\r\n|\r(?!$)|\n/.exec(this.pending))) {
      const line = this.pending.slice(0, match.index);
      this.pending = this.pending.slice(match.index + match[0].length);
      if (line === "") {
        this.frame();
      } else if (line.startsWith("data:")) {
        this.frameLength += line.length;
        if (this.frameLength > 4_000_000) {
          throw new Error(
            t("fcboard.the_ai_reply_is_too_large_narrow_your_question"),
          );
        }
        this.data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  }

  private frame() {
    if (!this.data.length) {
      return;
    }
    const data = this.data.join("\n");
    this.data = [];
    this.frameLength = 0;
    if (data === "[DONE]") {
      return;
    }
    let packet;
    try {
      packet = JSON.parse(data);
    } catch {
      throw new Error(
        t("fcboard.the_ai_endpoint_returned_invalid_json_check_its_address"),
      );
    }
    this.receive(packet);
  }

  finish() {
    this.push("\n\n");
  }
}

export class AIStream {
  private text = "";
  private completed = false;
  private stream = new ResponsesEventStream((packet) => this.receive(packet));

  constructor(
    private onDelta: (text: string) => void,
    private finalMessageOnly = false,
  ) {}

  push(chunk: string) {
    this.stream.push(chunk);
  }

  private receive(packet: any) {
    if (
      packet.error ||
      packet.type === "error" ||
      packet.type === "response.failed"
    ) {
      throw new Error(
        packet.error?.message ||
          packet.response?.error?.message ||
          packet.message ||
          t("fcboard.ai_request_failed"),
      );
    }
    if (packet.type === "response.incomplete") {
      throw new AIResponseLimitError();
    }
    if (this.completed) {
      return;
    }
    const delta =
      packet.type === "response.output_text.delta" ? packet.delta : "";
    if (typeof delta === "string" && delta) {
      this.text += delta;
      if (this.text.length > 4_000_000) {
        throw new Error(
          t("fcboard.the_ai_reply_is_too_large_narrow_your_question"),
        );
      }
      this.onDelta(delta);
    }
    if (packet.type === "response.completed") {
      // The terminal response is authoritative; never accept a broken partial JSON command.
      const final = readAIResult(
        JSON.stringify(packet.response),
        "responses",
        this.finalMessageOnly,
      );
      if (!this.text) {
        this.onDelta(final);
      }
      this.text = final;
      this.completed = true;
    }
  }

  finish() {
    this.stream.finish();
    if (!this.completed) {
      throw new Error(
        t(
          "fcboard.ai_connection_interrupted_the_incomplete_answer_was_not_inserted_please_try_again",
        ),
      );
    }
    if (!this.text.trim()) {
      throw new Error(
        t(
          "fcboard.ai_returned_no_content_check_that_the_model_supports_this_task",
        ),
      );
    }
    return this.text;
  }
}

export const postAI = async (
  url: string,
  key: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  onChunk: (text: string) => void,
  idempotencyKey?: string,
): Promise<{ status: number; data: string; stream: boolean }> => {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${key}`,
    ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
  };
  if (Capacitor.isNativePlatform()) {
    const id = crypto.randomUUID();
    let failure: unknown;
    const listener = await Classroom.addListener("aiStream", (event) => {
      if (event.id !== id || signal.aborted || failure) {
        return;
      }
      try {
        onChunk(event.chunk);
      } catch (error) {
        failure = error;
        void Classroom.cancelAIStream({ id }).catch(() => {});
      }
    });
    let detached: Promise<void> | undefined;
    const detach = () => (detached ||= listener.remove().catch(() => {}));
    const cancel = () => {
      void Classroom.cancelAIStream({ id }).catch(() => {});
      void detach();
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      const result = await abortable(
        Classroom.postAIStream({
          id,
          url,
          headers,
          body: JSON.stringify(body),
        }),
        signal,
      );
      signal.throwIfAborted();
      if (failure) {
        throw failure;
      }
      return result;
    } catch (error) {
      if (failure) {
        throw failure;
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      void detach();
    }
  }
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    signal.throwIfAborted();
    throw new Error(
      t(
        "fcboard.cannot_connect_to_ai_check_your_network_endpoint_and_browser_cors_settings",
      ),
    );
  }
  const stream =
    response.status >= 200 &&
    response.status < 300 &&
    !!response.body &&
    response.headers?.get("content-type")?.includes("text/event-stream");
  if (!stream) {
    return {
      status: response.status,
      data: await response.text(),
      stream: false,
    };
  }
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      onChunk(decoder.decode(value, { stream: true }));
    }
    onChunk(decoder.decode());
    return { status: response.status, data: "", stream: true };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
};
