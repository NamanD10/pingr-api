import { db } from "../db/db";
import { user } from "../db/schema";
import { eq } from "drizzle-orm";

export const getUserDetails = async (userId : string) => {
    const results = await db.select()
    .from(user)
    .where(
        eq(user.id, userId)
    );

    return results[0];
};