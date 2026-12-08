import axios from "axios";
import { BadRequestError, InternalError } from "../core/CustomError";
import { Task } from "../types/task.schema";
import { insertResponse } from "../models/responseModel";
import { getUserDetails } from "../models/userModel";
import {
  assertPublicTarget,
  BlockedTargetError,
  isBlockedTargetError,
  safeHttpAgent,
  safeHttpsAgent,
} from "../lib/safeHttp";

export async function makeApiCall(taskId: string, userId: string, task: Partial<Task>) {
  try {
    if (!task.reqMethod) {
      throw new BadRequestError("Property reqMethod is needed");
    }
    if (!task.targetUrl) {
      throw new BadRequestError("Property targetUrl is needed");
    }

    assertPublicTarget(task.targetUrl); // IP-literal/scheme check

    const startDate = new Date();
    const response = await axios({
      method: task.reqMethod.toLowerCase(),
      url: task.targetUrl,
      headers: task.headers ?? undefined,
      data: task.reqBody ?? undefined,
      validateStatus: () => true,
      timeout: 10_000,
      maxContentLength: 1_000_000,
      maxBodyLength: 1_000_000,
      maxRedirects: 0,          // redirects could point anywhere; not allowed
      proxy: false,             // ignoring HTTP(S)_PROXY env vars, 
      httpAgent: safeHttpAgent, // validates resolved IPs at connect time
      httpsAgent: safeHttpsAgent,
    });

    const durationMs = Date.now() - startDate.getTime();
    const endDate = new Date();

    if (response.status >= 200 && response.status < 300) {
      return await insertResponse({
        taskId,
        userId,
        executionDate: endDate,
        statusCode: response.status,
        statusMessage: response.statusText,
        durationMs,
      });
    } else if (response.status >= 300 && response.status < 500) {
      return await insertResponse({
        taskId,
        userId,
        executionDate: endDate,
        statusCode: response.status,
        statusMessage: response.statusText,
        durationMs,
        responseBody: JSON.stringify(response.data).slice(0, 2000),
        responseHeaders: response.headers,
      });
    } else {
      // 5XX
      const savedResponse = await insertResponse({
        taskId,
        userId,
        executionDate: endDate,
        statusCode: response.status,
        statusMessage: response.statusText,
        durationMs,
        responseBody: JSON.stringify(response.data).slice(0, 2000),
        responseHeaders: response.headers,
      });
      return savedResponse;
    }
  } catch (error: any) {
    const blockedTarget = isBlockedTargetError(error);

    await insertResponse({
      taskId,
      userId,
      executionDate: new Date(),
      statusCode: 0,
      statusMessage: "",
      durationMs: 0,
      responseBody: null,
      responseHeaders: null,
      errorCode: blockedTarget ? "BLOCKED_TARGET" : error.code,
      errorMessage: blockedTarget
        ? "Target resolves to a private or non-public address"
        : error.message,
    });

    // Not to retry blocked target
    if (blockedTarget) { 
      const original = error?.cause ?? error;
      console.warn(`[ssrf] ${task.targetUrl}: ${original.message}`);
      throw new BlockedTargetError();
    }

    throw new InternalError(`Unexpected error calling ${task.targetUrl}: ${error}`);
  }
}