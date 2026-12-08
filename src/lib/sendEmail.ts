import { Resend } from "resend";
import dotenv from "dotenv";
import { InternalError } from "../core/CustomError";
dotenv.config();

const resend = new Resend(process.env.RESEND_API_KEY);
const DASHBOARD_URL = "https://pingr.namandubey.in";

function escapeHtml(str: string) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
};

export const sendFailureEmail = async (opts : {
    to : string,
    taskId : string,
    taskTitle : string, 
    targetUrl : string,
}) => {
    
    const title = escapeHtml(opts.taskTitle);
    const url = escapeHtml(opts.targetUrl);

    try{
        console.log("Inside send failure email method");
        const { data, error } = await resend.emails.send({
            from: 'Pingr <worker@notifications.namandubey.in>',
            to: [opts.to],
            subject: 'Failure of Pingr request',
            html: `
                <div style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1a1d29;">
                <h2 style="margin: 0 0 16px; font-size: 18px;">A task failed</h2>

                <p style="margin: 0 0 4px; font-size: 13px; color: #6b6a63;">Task</p>
                <p style="margin: 0 0 16px; font-size: 15px;"><b>${title}</b></p>

                <p style="margin: 0 0 4px; font-size: 13px; color: #6b6a63;">Target URL</p>
                <p style="margin: 0 0 24px; font-size: 14px; font-family: monospace; word-break: break-all;">${url}</p>

                <a href="${DASHBOARD_URL}/tasks/${opts.taskId}"
                    style="display: inline-block; background: #1a1d29; color: #ffffff; padding: 10px 18px; border-radius: 4px; text-decoration: none; font-size: 14px;">
                    View task history
                </a>

                <p style="margin: 24px 0 0; font-size: 12px; color: #6b6a63;">
                    Check the task's execution history in your
                    <a href="${DASHBOARD_URL}" style="color: #2d5bff;">Pingr dashboard</a>
                    for the response details.
                </p>
                </div>
            `,
            text: `Your task ${opts.taskTitle} (${opts.targetUrl}) failed.\nView details: ${DASHBOARD_URL}`,
        });

        if (error) {
            console.error("Resend rejected email:", error);
            return { sent: false as const };
        }

        console.log("Failure email accepted by Resend, id:", data.id);
        return { sent: true as const, emailId: data.id };
    } catch (err) {
        // for catching network-level failure reaching Resend
        console.error("Failed to reach Resend:", err);
        return { sent: false as const };
    }
};