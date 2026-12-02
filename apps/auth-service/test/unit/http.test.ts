import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { HttpError, fail, parseBody, parseHeaders, reply } from "../../src/http";

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://x/", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

describe("fail", () => {
  test("throws an HttpError carrying status and body", () => {
    try {
      fail(409, "CODE", "msg");
      throw new Error("unreachable");
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      const e = error as HttpError;
      expect(e.status).toBe(409);
      expect(e.body).toEqual({ code: "CODE", message: "msg" });
    }
  });
});

describe("reply", () => {
  test("serialises json with the given status", async () => {
    const res = reply(201, { a: 1 });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ a: 1 });
  });
});

describe("parseBody", () => {
  const schema = z.object({ n: z.number() });

  test("returns parsed data", async () => {
    expect(await parseBody(post('{"n":3}'), schema)).toEqual({ n: 3 });
  });

  test("rejects malformed json with INVALID_JSON", async () => {
    const err = await parseBody(post("{"), schema).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(400);
    expect(err.body.code).toBe("INVALID_JSON");
  });

  test("rejects schema violations with VALIDATION_ERROR naming the field", async () => {
    const err = await parseBody(post('{"n":"x"}'), schema).catch((e) => e);
    expect(err.status).toBe(400);
    expect(err.body.code).toBe("VALIDATION_ERROR");
    expect(err.body.message).toContain("n");
  });
});

describe("parseHeaders", () => {
  const shape = { "x-user-id": z.string().uuid() };
  const id = "3abe5153-5829-47ed-a2f6-b91c7fb52166";

  test("returns validated headers", () => {
    expect(parseHeaders(post("", { "x-user-id": id }), shape)).toEqual({ "x-user-id": id });
  });

  test("missing header is a 401", () => {
    try {
      parseHeaders(post(""), shape);
      throw new Error("unreachable");
    } catch (error) {
      expect((error as HttpError).status).toBe(401);
    }
  });

  test("malformed header is a 401", () => {
    try {
      parseHeaders(post("", { "x-user-id": "42" }), shape);
      throw new Error("unreachable");
    } catch (error) {
      expect((error as HttpError).status).toBe(401);
    }
  });
});
