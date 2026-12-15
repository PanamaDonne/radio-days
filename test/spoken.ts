import { traceQualityTurn as traceTurn } from "../src/quality-eval-turn.ts";
import { replyTo as replyWithModel } from "../src/reply.ts";
import { scriptedHear } from "./heard-script.ts";

export const replyTo: typeof replyWithModel = (command, config, usedTokens, env, fetchImpl, gate) =>
  replyWithModel(command, config, usedTokens, env, fetchImpl, { ...gate, hear: gate?.hear ?? scriptedHear });

export const traceQualityTurn: typeof traceTurn = (input) => traceTurn({ ...input, hear: input.hear ?? scriptedHear });
