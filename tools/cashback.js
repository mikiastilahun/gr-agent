// Custom tools for the cashback verification use case.
//
// These call your cashback application's REST API. Point them at it with env:
//   CASHBACK_API_URL    base URL, e.g. https://cashback.internal/api
//   CASHBACK_API_TOKEN  bearer token (optional, if your API needs auth)
//
// Plain JS so it can be mounted and loaded at runtime with no build step.
// Adjust the paths/payloads below to match your actual API.
import { tool } from "langchain";
import { z } from "zod";

const BASE = process.env.CASHBACK_API_URL ?? "http://localhost:3000/api";
const TOKEN = process.env.CASHBACK_API_TOKEN;

function headers(extra = {}) {
  return {
    accept: "application/json",
    ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
    ...extra,
  };
}

async function asJson(res) {
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}: ${text.slice(0, 500)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const getApplication = tool(
  async ({ applicationId }) => {
    const res = await fetch(`${BASE}/applications/${encodeURIComponent(applicationId)}`, {
      headers: headers(),
    });
    // Expected to include submitted fields and a list of uploaded documents
    // (each with an id/url and type). Returned verbatim for the agent to inspect.
    return JSON.stringify(await asJson(res));
  },
  {
    name: "get_application",
    description:
      "Fetch a cashback application by id, including its submitted fields and the list of uploaded documents (with their ids/urls and types).",
    schema: z.object({
      applicationId: z.string().describe("The cashback application id."),
    }),
  },
);

export const getDocument = tool(
  async ({ applicationId, documentId }) => {
    const res = await fetch(
      `${BASE}/applications/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(documentId)}`,
      { headers: headers() },
    );
    // Return extracted text / structured metadata for the document. (If your
    // documents are images needing OCR/vision, do that extraction server-side
    // and return the text here, or extend this tool to return image content.)
    return JSON.stringify(await asJson(res));
  },
  {
    name: "get_document",
    description:
      "Fetch a single uploaded document for an application, returning its extracted text/metadata so it can be checked against the submitted fields.",
    schema: z.object({
      applicationId: z.string().describe("The cashback application id."),
      documentId: z.string().describe("The id of the document to fetch."),
    }),
  },
);

export const updateApplicationStatus = tool(
  async ({ applicationId, status, reason }) => {
    const res = await fetch(`${BASE}/applications/${encodeURIComponent(applicationId)}`, {
      method: "PATCH",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({ status, ...(reason ? { reason } : {}) }),
    });
    return JSON.stringify(await asJson(res));
  },
  {
    name: "update_application_status",
    description:
      'Update a cashback application\'s status (e.g. set it to "verified"). Only call this after confirming the application is correct. Optionally include a reason.',
    schema: z.object({
      applicationId: z.string().describe("The cashback application id."),
      status: z.string().describe('The new status, e.g. "verified" or "rejected".'),
      reason: z.string().optional().describe("Optional human-readable reason for the status change."),
    }),
  },
);
