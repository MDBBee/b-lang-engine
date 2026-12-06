import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { bearer, deviceAuthorization, emailOTP } from "better-auth/plugins";
import { db } from "../database/index.js";
import { sendEmail } from "../email/resend.js";
import { env } from "../config.js";

/** The only client allowed to start a device login. */
export const MCP_CLIENT_ID = "b-lang-mcp";

const engineOrigin = env.ENGINE_PUBLIC_URL ?? `http://localhost:${env.PORT}`;

/**
 * The OAuth callbacks point at **this engine**, not at the frontend.
 *
 * Better Auth's handler is mounted here, at `/api/auth/*splat`. The view has no
 * `app/api/` route handlers and no rewrites, so a callback sent to `FRONTEND_URL` lands
 * on a Next.js 404 with the provider's `code` in the query string — the sign-in looks
 * like it worked right up until the redirect.
 *
 * Each provider's console must list the matching URI verbatim:
 *   <engine origin>/api/auth/callback/google
 */
const socialProviders = {
  ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? {
        google: {
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          redirectURI: new URL("/api/auth/callback/google", engineOrigin).toString(),
        },
      }
    : {}),
  ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
    ? {
        github: {
          clientId: env.GITHUB_CLIENT_ID,
          clientSecret: env.GITHUB_CLIENT_SECRET,
          redirectURI: new URL("/api/auth/callback/github", engineOrigin).toString(),
        },
      }
    : {}),
};

/**
 * Which social providers this deployment actually registered.
 *
 * Derived from `socialProviders` above rather than restated, so it cannot drift from what
 * Better Auth was given. The sign-in form reads this to decide which buttons to draw: a
 * provider whose env pair is absent has no route behind it, and offering a button that
 * can only fail is worse than not offering one. Adding the GitHub pair to the environment
 * is therefore the whole of enabling GitHub — no view change needed.
 */
export const enabledSocialProviders = Object.keys(socialProviders) as Array<
  "google" | "github"
>;

export const auth = betterAuth({
  baseURL: env.FRONTEND_URL,
  // Engine origin is in the trusted list so same-origin fetches from the
  // hosted /device page pass Better Auth's origin check.
  trustedOrigins: [env.FRONTEND_URL, engineOrigin],
  database: drizzleAdapter(db, {
    provider: "pg",
  }),
  user: {
    additionalFields: {
      role: {
        type: ["user", "admin"],
        required: false,
        defaultValue: "user",
        input: false,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    /**
     * Sets a password, whether or not the account ever had one.
     *
     * Two flows land here and both are wanted: "I forgot my password", and "this email
     * already signs in with Google — I would also like a password". Better Auth's
     * `resetPassword` **creates** the `credential` account when none exists, so one email
     * serves both, and the account ends up with several sign-in methods on one user row.
     *
     * It is also the only safe way to add the second method: a password typed into the
     * sign-up form cannot be honoured on the spot, because anyone who knows the address
     * would then own the account. Proving the inbox is the point of the link.
     *
     * **Better Auth's own `url` argument is deliberately unused.** It is built from
     * `baseURL`, which is `FRONTEND_URL`, giving
     * `<view>/api/auth/reset-password/<token>` — and the view has no `app/api/` route
     * handlers and no rewrites, so that is a Next.js 404 with a live token in the path.
     * The same mistake as aiming an OAuth `redirectURI` at the frontend. The link points
     * straight at the view's own page instead, which posts the token back here.
     */
    async sendResetPassword({ user, token }) {
      const link = new URL("/reset-password", env.FRONTEND_URL);
      link.searchParams.set("token", token);
      await sendEmail(
        user.email,
        "Set your b-lang password",
        `<p>Use this link to set a password for your b-lang account:</p>` +
          `<p><a href="${link.toString()}">Set my password</a></p>` +
          `<p>The link expires in an hour. If you did not ask for it, you can ignore this email — nothing changes until a password is set.</p>`
      );
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
  },
  plugins: [
    // Lets the MCP server sign in as an admin: it shows a code, the admin approves
    // it at /device in the browser (served by this engine), and the server receives
    // a session token. The page is engine-hosted so MCP needs only the engine, not
    // the view app. ENGINE_PUBLIC_URL overrides the default localhost origin.
    deviceAuthorization({
      verificationUri: new URL("/device", engineOrigin).toString(),
      expiresIn: "10m",
      interval: "5s",
      validateClient: (clientId) => clientId === MCP_CLIENT_ID,
    }),
    // Accepts that session token as `Authorization: Bearer`. A deliberate,
    // admin-approved exception to the cookie-only rule (see taxi-bank-plan.md).
    bearer(),
    emailOTP({
      overrideDefaultEmailVerification: true,
      otpLength: 6,
      expiresIn: 300,
      allowedAttempts: 5,
      async sendVerificationOTP({ email, otp }) {
        await sendEmail(
          email,
          "Your b-lang verification code",
          `<p>Your b-lang verification code is <strong>${otp}</strong>.</p><p>It expires in five minutes.</p>`
        );
      },
    }),
  ],
  socialProviders,
  rateLimit: {
    enabled: true,
    customRules: {
      "/email-otp/send-verification-otp": { window: 60, max: 3 },
      "/email-otp/verify-email": { window: 60, max: 10 },
      "/device/code": { window: 60, max: 5 },
      "/device/approve": { window: 60, max: 10 },
      // Each one sends an email to an address the caller only has to name, so these are
      // the two cheapest ways to make this app mail a stranger.
      "/request-password-reset": { window: 60, max: 3 },
      "/reset-password": { window: 60, max: 10 },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (context) => {
      // Only an admin may approve a device: the token it yields reaches bank data.
      if (context.path === "/device/approve") {
        const session = await getSessionFromCtx(context);
        if ((session?.user as { role?: string } | undefined)?.role !== "admin") {
          throw new APIError("FORBIDDEN", { message: "Only an admin can approve an agent sign-in." });
        }
        return;
      }

      if (
        context.path === "/email-otp/verify-email" ||
        (context.path === "/email-otp/send-verification-otp" &&
          context.body?.type === "email-verification")
      ) {
        return;
      }

      if (context.path.startsWith("/email-otp/") || context.path === "/sign-in/email-otp") {
        throw new APIError("FORBIDDEN", {
          message: "Email codes are only enabled for new account verification.",
        });
      }
    }),
  },
  advanced: {
    ipAddress: {
      ipAddressHeaders: ["x-forwarded-for"],
    },
    /**
     * Widens the session cookie to the domain both apps sit under.
     *
     * The engine and the view are separate hosts in production, and a cookie with no
     * `Domain` is sent to the engine alone. The browser's own calls therefore worked while
     * the view's server-side `getServerSession` saw nothing, so `/app` redirected a
     * signed-in user straight back to the landing page.
     *
     * The domain must be given explicitly: Better Auth otherwise falls back to the
     * `baseURL` hostname, which is the *view*, and would scope the engine's cookie to a
     * host that never sets it. `sameSite: "lax"` stays correct — subdomains of one
     * registrable domain are same-site.
     */
    ...(env.COOKIE_DOMAIN
      ? { crossSubDomainCookies: { enabled: true as const, domain: env.COOKIE_DOMAIN } }
      : {}),
    useSecureCookies: env.NODE_ENV === "production",
    defaultCookieAttributes: {
      httpOnly: true,
      secure: env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    },
  },
});
