import { BadRequestError, InternalError } from "../core/CustomError";
import { user } from "../db/schema";
import { sendFailureEmail } from "../lib/sendEmail";
import { getTaskById, updateTask } from "../models/taskModel";
import { makeApiCall } from "./processFunctions";
import { UnrecoverableError } from "bullmq";
import parser from 'cron-parser';
import { getUserDetails } from "../models/userModel";

export default async function processTask(userId: string, taskId: string) {
    const task = await getTaskById(userId, taskId);
    const userEmail = (await getUserDetails(userId)).email;
    const apiTask = {
        targetUrl : task.targetUrl,
        headers : task.headers,
        reqMethod : task.reqMethod,
        reqBody : task.reqBody
    };

    const startTime = Date.now();

    try {
        const response = await makeApiCall(taskId, userId, apiTask);
        //cant just send apiTask to the function due to missing id field in task.schema (zod)
        const endTime = new Date();
        const duration = endTime.getTime() - startTime;
        console.log(`[${new Date().toISOString()}] Completed task ${taskId} in ${duration/1000} seconds`);
        
        
        if(task.isRepeatable){
            if(!task.repeatPattern){
                throw new BadRequestError("Repeat pattern is required for repeatable jobs");
            }
            
            //handling of repeatable tasks
            const interval = parser.parse(task.repeatPattern);
            let nextRun = interval.next().toDate();
            await updateTask(userId, taskId, {
                attempts : 1,
                status : 'PENDING',
                nextRunAt : nextRun, 
                lastRunAt : endTime
            });
        }
        else {
            //Immediate or scheduled task gives us status code 3xx or greater we mark it as failed
            if(response.statusCode! >= 300){
                await updateTask(userId, taskId, {
                    status : 'FAILED',
                    lastRunAt : endTime
                });
                //To send email for every status code other than 2xx
                const emailSent = sendFailureEmail({to: userEmail, taskId: taskId, taskTitle: task.title, targetUrl: task.targetUrl});
            }
            else {
                await updateTask(userId, taskId, {
                status: 'COMPLETED',
                lastRunAt : endTime
                });
            }
        }
    } 
    catch(error : any) {
        if (error instanceof UnrecoverableError) {
            await updateTask(userId, taskId, { status: 'FAILED', lastRunAt: new Date() });
            throw error;
        }
        throw new InternalError(`Task ${taskId} failed: ${error.message}`);
    }
};