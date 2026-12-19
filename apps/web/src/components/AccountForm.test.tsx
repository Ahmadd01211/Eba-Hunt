import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountForm } from "./AccountForm";

const props = { password: true, google: true, mail: true, submitAction: vi.fn(), googleAction: vi.fn() };
afterEach(() => { history.replaceState(null, "", "/"); });

it("keeps login, signup and recovery connected with accessible password controls", async () => {
  const user = userEvent.setup();
  render(<AccountForm {...props} mode="login" />);
  expect(screen.getByLabelText("Email address")).toHaveAttribute("autocomplete", "email");
  expect(screen.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
  expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/signup");
  const password = screen.getByLabelText("Password");
  expect(password).toHaveAttribute("type", "password");
  await user.click(screen.getByRole("button", { name: "Show password" }));
  expect(password).toHaveAttribute("type", "text");
  await user.click(screen.getByRole("button", { name: "Hide password" }));
  expect(password).toHaveAttribute("type", "password");
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
});

it("explains the separate Google identity on signup and requires a long password", () => {
  render(<AccountForm {...props} mode="signup" />);
  expect(screen.getByText(/keep your searches/i)).toBeVisible();
  expect(screen.getByLabelText("Password")).toHaveAttribute("minlength", "12");
});

it("does not offer to send mail when the sender is absent", () => {
  render(<AccountForm {...props} mode="forgot-password" mail={false} />);
  expect(screen.getByText(/email delivery/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send reset link" })).toBeDisabled();
});

it("asks for the original password before activating a signup", async () => {
  history.replaceState(null, "", "/verify-email#token=" + "y".repeat(43));
  render(<AccountForm {...props} mode="verify-email" />);
  expect(await screen.findByLabelText("Password")).toHaveAttribute("autocomplete", "current-password");
  expect(screen.queryByRole("link", { name: "Forgot password?" })).toBeNull();
});

it("offers a new link when the reset token is missing", async () => {
  render(<AccountForm {...props} mode="reset-password" />);
  expect(await screen.findByRole("link", { name: "Request a new link" })).toHaveAttribute("href", "/forgot-password");
  expect(screen.queryByLabelText("New password")).toBeNull();
});

it("takes the secret out of browser history and reports mismatched passwords", async () => {
  history.replaceState(null, "", "/reset-password#token=" + "x".repeat(43));
  const user = userEvent.setup();
  const submitAction = vi.fn();
  render(<AccountForm {...props} mode="reset-password" submitAction={submitAction} />);
  await user.type(await screen.findByLabelText("New password"), "This is a mock passphrase");
  expect(window.location.hash).toBe("");
  await user.type(screen.getByLabelText("Confirm new password"), "a different test password");
  await user.click(screen.getByRole("button", { name: "Save password" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/do not match/);
  expect(submitAction).not.toHaveBeenCalled();
});
