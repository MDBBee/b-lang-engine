import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { db } from "../database/index.js";
import { sendEmail } from "../email/resend.js";
import { env } from "../config.js";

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

export const auth = betterAuth({
  baseURL: env.FRONTEND_URL,
  trustedOrigins: [env.FRONTEND_URL],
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
    },
  },
  hooks: {
    before: createAuthMiddleware(async (context) => {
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
