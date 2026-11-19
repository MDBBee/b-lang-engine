CREATE TABLE "llm_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"value" text NOT NULL,
	"label" text NOT NULL,
	"contextWindow" integer NOT NULL,
	"declaredToolCalling" boolean DEFAULT false NOT NULL,
	"declaredStructuredOutputs" boolean DEFAULT false NOT NULL,
	"declaredVision" boolean DEFAULT false NOT NULL,
	"declaredAt" timestamp with time zone,
	"probedToolCalling" text,
	"probedStructuredOutputs" text,
	"probedVision" text,
	"probedStreaming" text,
	"probeNotes" jsonb,
	"probedAt" timestamp with time zone,
	"pricingIn" numeric,
	"pricingOut" numeric,
	"enabledFor" text[] DEFAULT '{}' NOT NULL,
	"taxiExamBaseline" text DEFAULT 'unmeasured' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_models_value_unique" UNIQUE("value")
);
--> statement-breakpoint
-- Seed the catalogue from the hardcoded LLM_MODELS array so behaviour is unchanged on day one.
-- Idempotent, and part of the migration so no environment can be left with an empty table.
--
-- "declaredStructuredOutputs" carries the real manual check of 2026-11-17 against
-- openrouter.ai/api/v1/models. Tool calling and vision were NEVER checked, so they stay false
-- and "declaredAt" stays NULL: the UI must read that as "never verified" and prompt a Verify.
-- One known fact not recorded as a probe, because no probe was run: core/vision/llm.ts captions
-- production images with nvidia/nemotron-3.5-super-vl:free, so its vision support is established
-- by use. That is why it alone carries 'vision' in "enabledFor".
--
-- "enabledFor" reproduces the four hand-kept lists exactly: TUTORIAL_MODELS, EVALUATION_MODELS
-- and CHATBOT_MODELS were all seven models, and TAXI_EXAM_MODEL_OPTIONS was
-- structuredOutputs AND taxiExamBaseline <> 'failed', which is gpt-4o-mini and nemotron-3.5-super-vl.
INSERT INTO "llm_models"
	("provider", "value", "label", "contextWindow", "declaredStructuredOutputs", "enabledFor", "taxiExamBaseline")
VALUES
	('OpenAI', 'openai/gpt-4o-mini', 'GPT-4o Mini', 128000, true,
		ARRAY['tutorial','evaluation','chatbot','taxi-exam'], 'passed'),
	('Qwen', 'qwen/qwen3.7-flash', 'Qwen 3.7 Flash', 1000000, false,
		ARRAY['tutorial','evaluation','chatbot'], 'unmeasured'),
	('NVIDIA', 'nvidia/nemotron-3.5-super-vl:free', 'Nemotron 3.5 Super VL', 1000000, true,
		ARRAY['tutorial','evaluation','chatbot','taxi-exam','vision'], 'unmeasured'),
	('NVIDIA', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'Nemotron 3 Nano 30b', 256000, false,
		ARRAY['tutorial','evaluation','chatbot'], 'unmeasured'),
	('GOOGLE', 'google/gemma-4-26b-a4b-it:free', 'Google Gemma 4 26b', 256000, false,
		ARRAY['tutorial','evaluation','chatbot'], 'unmeasured'),
	('COHERE', 'cohere/north-mini-code:free', 'Cohere Mini Code', 256000, false,
		ARRAY['tutorial','evaluation','chatbot'], 'unmeasured'),
	('OPENROUTER', 'openrouter/free', 'Openrouter Free', 128000, true,
		ARRAY['tutorial','evaluation','chatbot'], 'failed')
ON CONFLICT ("value") DO NOTHING;
