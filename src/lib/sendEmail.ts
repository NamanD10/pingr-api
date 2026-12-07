import { Resend } from "resend";
import dotenv from "dotenv";
import { InternalError } from "../core/CustomError";
dotenv.config();

const resend = new Resend(process.env.RESEND_API_KEY);

export const sendFailureEmail = async (opts : {
    to :string,
    taskTitle : string, 
    targetUrl : string,
}) => {
    
    try{
        const { data, error } = await resend.emails.send({
            from: 'namandubey10@gmail.com',
            to: [opts.to],
            subject: 'Failure of Pingr request',
            html: `
            <p>Your task <b>${opts.taskTitle}</b> failed.</p>
            <p>URL: ${opts.targetUrl}<br/>
            `,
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
