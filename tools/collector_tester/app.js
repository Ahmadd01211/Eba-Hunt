"use strict";

const form = document.querySelector("#form");
const button = document.querySelector("#submit");
const resultBox = document.querySelector("#result");
const sampleButton = document.querySelector("#preview-sample");
const uploadButton = document.querySelector("#preview-upload");
const sampleResult = document.querySelector("#sample-result");

function show(id, value) {
  document.querySelector(id).textContent = value == null ? "Unavailable" : String(value);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  button.disabled = true;
  button.textContent = "Checking…";
  resultBox.hidden = false;
  show("#status", "Request running");
  show("#message", "Waiting for the local collector…");
  show("#units", "—");
  show("#requests", "—");
  show("#reason", "—");
  show("#details", "");

  try {
    const response = await fetch("/api/collections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        item_id: document.querySelector("#item-id").value.trim(),
        days: Number(document.querySelector("#days").value),
      }),
    });
    const data = await response.json();
    const windows = Array.isArray(data.windows) ? data.windows : [];
    const complete = windows.length > 0 && windows.every((window) => window.complete === true);
    show("#status", response.ok ? (complete ? "History window complete" : "Collector returned a partial or unverified result") : "Collector request failed");
    show("#message", data.detail || (complete ? "The collector marked every requested window complete." : "Review the stop reason and response details below."));
    const total = windows.reduce((sum, window) => sum + (Number.isFinite(window.units_sold) ? window.units_sold : 0), 0);
    show("#units", windows.length && windows.every((window) => Number.isFinite(window.units_sold)) ? total : "Unavailable");
    show("#requests", data.requests_used);
    show("#reason", data.stop_reason);
    show("#details", JSON.stringify(data, null, 2));
  } catch (_error) {
    show("#status", "Could not reach the local tester");
    show("#message", "Check that the local tester and collector are running, then try again.");
  } finally {
    button.disabled = false;
    button.textContent = "Run collector check";
  }
});

sampleButton.addEventListener("click", async () => {
  sampleButton.disabled = true;
  sampleButton.textContent = "Loading saved sample…";
  sampleResult.hidden = false;
  show("#sample-status", "Reading checked-in sample");
  show("#sample-message", "This preview is offline and does not contact eBay.");
  show("#sample-rows", "—");
  show("#sample-units", "—");
  show("#sample-details", "");
  try {
    const itemId = document.querySelector("#item-id").value.trim();
    const response = await fetch(`/api/sample?item_id=${encodeURIComponent(itemId)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "No saved sample is available.");
    show("#sample-status", "Parsed saved data · partial only");
    show("#sample-message", "This is from the saved capture, not a fresh eBay fetch. Table rows and quantity units differ; no complete-history claim is made.");
    show("#sample-rows", data.parsed_rows);
    show("#sample-units", data.observed_row_units);
    show("#sample-details", JSON.stringify(data.sample_rows, null, 2));
  } catch (error) {
    show("#sample-status", "No saved sample for this item");
    show("#sample-message", error.message);
  } finally {
    sampleButton.disabled = false;
    sampleButton.textContent = "Preview saved sample (offline)";
  }
});

uploadButton.addEventListener("click", async () => {
  const file = document.querySelector("#history-file").files[0];
  if (!file) {
    sampleResult.hidden = false;
    show("#sample-status", "Choose a saved HTML file first");
    show("#sample-message", "Save the item purchase-history page from your signed-in eBay browser, then select it here.");
    return;
  }
  if (file.size > 2_000_000) {
    sampleResult.hidden = false;
    show("#sample-status", "File is too large");
    show("#sample-message", "Choose an HTML file no larger than 2 MB.");
    return;
  }

  uploadButton.disabled = true;
  uploadButton.textContent = "Parsing saved page…";
  sampleResult.hidden = false;
  show("#sample-status", "Parsing locally");
  show("#sample-message", "Reading the selected file; no eBay request is being made.");
  show("#sample-rows", "—");
  show("#sample-units", "—");
  show("#sample-details", "");
  try {
    const response = await fetch("/api/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        item_id: document.querySelector("#item-id").value.trim(),
        html: await file.text(),
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "The saved page could not be parsed.");
    show("#sample-status", data.status === "parsed_partial" ? "Uploaded page parsed · partial only" : "No purchase-history table recognized");
    show("#sample-message", "Parsed in memory on this PC. Confirm the saved page is for the item number above; identity and full-history coverage are not verified.");
    show("#sample-rows", data.parsed_rows);
    show("#sample-units", data.observed_row_units);
    show("#sample-details", JSON.stringify(data.sample_rows, null, 2));
  } catch (error) {
    show("#sample-status", "Could not parse uploaded page");
    show("#sample-message", error.message || "Check that the file is valid UTF-8 HTML and try again.");
  } finally {
    uploadButton.disabled = false;
    uploadButton.textContent = "Parse uploaded page locally";
  }
});
