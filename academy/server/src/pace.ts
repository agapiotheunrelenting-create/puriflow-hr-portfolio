// Answers and taps come from people, one at a time. A learner sending more than a person could is slowed down, so a
// script can't hammer the games' answers.
import type { NextFunction, Request, Response } from "express";
import { HttpError, rateLimiter } from "../../../server/src/http.js";
import { config } from "./config.js";

export function pace(perMinute: number) {
  const ok = rateLimiter(perMinute, 60_000);
  return (req: Request, _res: Response, next: NextFunction) =>
    ok(String(req.learner!.id)) ? next() : next(new HttpError(429, "Slow down a little, then try again."));
}

export const answerPace = () => pace(config.answersPerMinute);
export const tapPace = () => pace(config.answersPerMinute * 3);
