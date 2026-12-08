import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api"
import { bearer, deviceAuthorization, emailOTP } from "better-auth/plugins"
import { db } from "../database/index.js"
import { sendEmail } from "../email/resend.js"
import { allowedOrigins, cookieDomain, engineOrigin, env, frontendOrigin } from "../config.js"
import { blockStatus } from "./blocks.js"

/** The only client allowed to start a device login. */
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
  /**
   * The one place a blocked account is refused a new session.
   *
   * Every way in creates a session, so this single hook covers email and password, Google
   * and GitHub, the auto sign-in after email verification and the agent device login —
   * which a check per sign-in route would not.
   *
   * The two paths report it differently, and `code` is what makes the second one work.
   * Email and password surfaces this `message` verbatim, since
   * `auth-form.tsx#describeAuthError` passes anything under a 500 through. A social
   * sign-in throws inside the OAuth callback, which **only** redirects to
   * `errorCallbackURL` when the thrown error carries a `body.code` (read in
   * `api/routes/callback.mjs`) — without one it rethrows and the person is left looking at
   * raw JSON on the engine's own origin. `sign-in/page.tsx` turns the code into a
   * sentence; it deliberately ignores the `error_description` travelling beside it, which
   * is a query parameter anyone could write.
   *
   * The block is **not** declared in `user.additionalFields` on purpose: Better Auth
   * returns those on the session and accepts them at `/update-user`, so a forgotten
   * `input: false` would be a user clearing their own block.
   */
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

    // Only when this engine actually answers on that domain. A `Domain` the browser
    // does not recognise makes it discard the cookie outright, which reads as a sign-in
    // that worked and then immediately asked to sign in again; `config.ts` says so on
    // startup when it has to ignore the setting.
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
