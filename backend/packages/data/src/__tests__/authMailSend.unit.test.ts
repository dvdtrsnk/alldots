import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendMailWithTimeout } from "../auth/authMailSend.js";

describe("sendMailWithTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const message = { from: "from@example.test", to: "to@example.test", subject: "s", text: "t", html: "<p>t</p>" };

  it("rejects naming the mail once the transporter has not answered within the timeout", async () => {
    const transporter = { sendMail: vi.fn(() => new Promise<never>(() => {})) };

    const sent = sendMailWithTimeout(transporter, message, 1_000, "Invite email");
    const outcome = expect(sent).rejects.toThrow("Invite email send timed out after 1000ms");
    await vi.advanceTimersByTimeAsync(1_000);

    await outcome;
    expect(transporter.sendMail).toHaveBeenCalledWith(message);
  });

  it("leaves no pending timer behind after a send that completes", async () => {
    const transporter = { sendMail: vi.fn().mockResolvedValue({}) };

    await sendMailWithTimeout(transporter, message, 1_000, "Invite email");

    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no pending timer behind after a send that fails and passes the failure on unchanged", async () => {
    const failure = new Error("smtp refused");
    const transporter = { sendMail: vi.fn().mockRejectedValue(failure) };

    await expect(sendMailWithTimeout(transporter, message, 1_000, "Invite email")).rejects.toBe(failure);

    expect(vi.getTimerCount()).toBe(0);
  });
});
