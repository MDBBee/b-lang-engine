import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { bearer, deviceAuthorization, emailOTP } from "better-auth/plugins";
import { db } from "../database/index.js";
import { sendEmail } from "../email/resend.js";
import { env } from "../config.js";

/** The only client allowed to start a device login. */
export const MCP_CLIENT_ID = "b-lang-mcp";

const socialProviders = {
  ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? {
        google: {
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          redirectURI: new URL("/api/auth/callback/google", env.FRONTEND_URL).toString(),
        },
      }
    : {}),
  ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
    ? {
        github: {
          clientId: env.GITHUB_CLIENT_ID,
          clientSecret: env.GITHUB_CLIENT_SECRET,
          redirectURI: new URL("/api/auth/callback/github", env.FRONTEND_URL).toString(),
        },
      }
    : {}),
};

const engineOrigin = env.ENGINE_PUBLIC_URL ?? `http://localhost:${env.PORT}`;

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
    useSecureCookies: env.NODE_ENV === "production",
    defaultCookieAttributes: {
      httpOnly: true,
      secure: env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    },
  },
});
