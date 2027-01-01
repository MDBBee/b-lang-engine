import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api"
import { bearer, deviceAuthorization, emailOTP } from "better-auth/plugins"
import { db } from "../database/index.js"
import { sendEmail } from "../email/resend.js"
import { allowedOrigins, cookieDomain, engineOrigin, env, frontendOrigin } from "../config.js"
import { blockStatus } from "./blocks.js"

export const MCP_CLIENT_ID = "b-lang-mcp"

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
}

export const enabledSocialProviders = Object.keys(socialProviders) as Array<"google" | "github">

export const auth = betterAuth({
  baseURL: frontendOrigin,

  trustedOrigins: allowedOrigins,
  database: drizzleAdapter(db, {
    provider: "pg",
  }),
  user: {
    additionalFields: {
      role: {
        type: ["user", "pro", "admin"],
        required: false,
        defaultValue: "user",
        input: false,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,

    async sendResetPassword({ user, token }) {
      const link = new URL("/reset-password", frontendOrigin)
      link.searchParams.set("token", token)
      await sendEmail(
        user.email,
        "Set your b-lang password",
        `<p>Use this link to set a password for your b-lang account:</p>` +
          `<p><a href="${link.toString()}">Set my password</a></p>` +
          `<p>The link expires in an hour. If you did not ask for it, you can ignore this email — nothing changes until a password is set.</p>`,
      )
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
  },
  plugins: [
    deviceAuthorization({
      verificationUri: new URL("/device", engineOrigin).toString(),
      expiresIn: "10m",
      interval: "5s",
      validateClient: (clientId) => clientId === MCP_CLIENT_ID,
    }),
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
          `<p>Your b-lang verification code is <strong>${otp}</strong>.</p><p>It expires in five minutes.</p>`,
        )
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
      "/request-password-reset": { window: 60, max: 3 },
      "/reset-password": { window: 60, max: 10 },
    },
  },
  databaseHooks: {
    session: {
      create: {
        async before(newSession) {
          const { blocked, until } = await blockStatus(newSession.userId)
          if (!blocked) return

          throw new APIError("FORBIDDEN", {
            code: "ACCOUNT_BLOCKED",
            message: until
              ? `This account is blocked until ${until.toUTCString()}.`
              : "This account has been blocked. Contact an administrator.",
          })
        },
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (context) => {
      if (context.path === "/device/approve") {
        const session = await getSessionFromCtx(context)
        if ((session?.user as { role?: string } | undefined)?.role !== "admin") {
          throw new APIError("FORBIDDEN", {
            message: "Only an admin can approve an agent sign-in.",
          })
        }
        return
      }

      if (
        context.path === "/email-otp/verify-email" ||
        (context.path === "/email-otp/send-verification-otp" &&
          context.body?.type === "email-verification")
      ) {
        return
      }

      if (context.path.startsWith("/email-otp/") || context.path === "/sign-in/email-otp") {
        throw new APIError("FORBIDDEN", {
          message: "Email codes are only enabled for new account verification.",
        })
      }
    }),
  },
  advanced: {
    ipAddress: {
      ipAddressHeaders: ["x-forwarded-for"],
    },

    ...(cookieDomain
      ? {
          crossSubDomainCookies: {
            enabled: true as const,
            domain: cookieDomain,
          },
        }
      : {}),
    useSecureCookies: env.NODE_ENV === "production",
    defaultCookieAttributes: {
      httpOnly: true,
      secure: env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    },
  },
})
