import express, { NextFunction, Request, Response } from 'express';
import cors from "cors";
import { taskRouter } from './routes/taskRoute';
import { ApiError } from './core/AppError';
import { InternalError } from './core/CustomError';
import { queueRouter } from './routes/queueRoute';
import { toNodeHandler } from "better-auth/node";
import { auth } from './lib/auth';
import { requireAuth } from './middlewares/auth';
import { createWorker } from "./workers/taskWorker";
import dotenv from 'dotenv';
import { statsRouter } from './routes/statsRoute';

dotenv.config();

const primaryWorker = createWorker();
primaryWorker.run();
const secondaryWorker = createWorker();
secondaryWorker.run();
const thirdWorker = createWorker();
thirdWorker.run();
const fourthWorker = createWorker();
fourthWorker.run();

const app = express();
app.set('trust proxy', 1);

const port = process.env.PORT!;
const FRONTEND_URL = process.env.FRONTEND_URL!;
const FRONTEND_CUSTOM_URL = process.env.FRONTEND_CUSTOM_URL!;
const origins = [FRONTEND_URL, FRONTEND_CUSTOM_URL];
if (process.env.NODE_ENV !== "production") origins.push("http://localhost:3000");

app.use(cors({
    origin : origins,
    credentials : true
}));

app.all('/api/auth/{*any}', toNodeHandler(auth));

app.use(express.json());

app.use('/tasks', requireAuth, taskRouter);
app.use('/queue', requireAuth, queueRouter);
app.use('/stats', requireAuth, statsRouter);

app.use((err: Error, req : Request, res: Response, next: NextFunction) => {
    if(err instanceof ApiError) {
        ApiError.handle(err, res)
    }
    else {
        ApiError.handle(new InternalError(), res);
    }
    return;
});


app
 .listen(port, () => {
     console.log(`App listening on port ${port}`)
 })
 .on("error", e => console.error(e));