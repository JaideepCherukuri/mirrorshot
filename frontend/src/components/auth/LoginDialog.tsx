import React, { useState } from "react";
import { login } from "../../lib/auth";

interface Props {
  open: boolean;
}

function LoginDialog({ open }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isNewAccount, setIsNewAccount] = useState(false);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setIsSubmitting(true);

    try {
      if (isNewAccount) {
        // Confirming new account
        if (password !== confirmPassword) {
          setError("Passwords don't match.");
          setIsSubmitting(false);
          return;
        }
        const result = await login(email, password, true);
        if (!result.ok) {
          setError(result.error || "Failed to create account.");
        }
      } else {
        // Try login first
        const result = await login(email, password);
        if (result.needsConfirm) {
          // Account doesn't exist -- ask for password confirmation
          setIsNewAccount(true);
          setError("");
        } else if (!result.ok) {
          setError(result.error || "Login failed.");
        }
      }
    } catch {
      setError("Connection error. Please try again.");
    }

    setIsSubmitting(false);
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-white/70 dark:bg-[#0d1424]/70 backdrop-blur-xl">
      <div className="w-full max-w-sm mx-4 rounded-2xl bg-white/90 dark:bg-[#1b2435] backdrop-blur-2xl glass-dialog border border-gray-200/30 dark:border-[#2d3a50] overflow-hidden">
        {/* Header */}
        <div className="px-6 pt-8 pb-4 text-center">
          <h1 className="text-2xl font-bold text-[#222222] dark:text-[#e8ecff]">
            Mirrorfast
          </h1>
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
            {isNewAccount
              ? "Create your account"
              : "Sign in to continue"}
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="px-6 pb-8 space-y-4">
          <div>
            <input
              type="email"
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
              disabled={isNewAccount}
              className="w-full rounded-xl border border-white/20 dark:border-[#2d3a50] bg-white/50 dark:bg-[#222d41] px-4 py-3 text-sm text-[#222222] dark:text-[#f4f6ff] placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-[#155dfc] focus:border-transparent disabled:opacity-60 transition-all backdrop-blur-sm"
            />
          </div>

          <div>
            <input
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              disabled={isNewAccount}
              className="w-full rounded-xl border border-white/20 dark:border-[#2d3a50] bg-white/50 dark:bg-[#222d41] px-4 py-3 text-sm text-[#222222] dark:text-[#f4f6ff] placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-[#155dfc] focus:border-transparent disabled:opacity-60 transition-all backdrop-blur-sm"
            />
          </div>

          {isNewAccount && (
            <div>
              <input
                type="password"
                placeholder="Confirm password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={6}
                autoFocus
                className="w-full rounded-xl border border-white/20 dark:border-[#2d3a50] bg-white/50 dark:bg-[#222d41] px-4 py-3 text-sm text-[#222222] dark:text-[#f4f6ff] placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-[#155dfc] focus:border-transparent transition-all backdrop-blur-sm"
              />
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                No account found. Confirm your password to create one.
              </p>
            </div>
          )}

          {error && (
            <p className="text-sm text-[#e7000b]">{error}</p>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded-xl bg-[#155dfc] hover:bg-[#155dfc]/90 disabled:bg-[#155dfc]/50 px-4 py-3 text-sm font-medium text-white transition-colors focus:outline-none focus:ring-2 focus:ring-[#155dfc] focus:ring-offset-2 dark:focus:ring-offset-[#131b2b]"
          >
            {isSubmitting
              ? "..."
              : isNewAccount
                ? "Create Account & Sign In"
                : "Continue"}
          </button>

          {isNewAccount && (
            <button
              type="button"
              onClick={() => {
                setIsNewAccount(false);
                setConfirmPassword("");
                setError("");
              }}
              className="w-full text-sm text-gray-500 dark:text-gray-400 hover:text-[#222222] dark:hover:text-[#e8ecff] transition-colors"
            >
              Back to sign in
            </button>
          )}
        </form>
      </div>
    </div>
  );
}

export default LoginDialog;
