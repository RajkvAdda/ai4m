import mongoose, { Model, Schema } from "mongoose";
import bcrypt from "bcryptjs";
import { IUser } from "@/types/user";

const userSchema = new Schema<IUser>(
  {
    id: { type: String, required: true, unique: true, index: true },
    email: { type: String, required: true, unique: true, index: true },
    password: { type: String, required: true },
    name: { type: String, required: true },
    avator: { type: String },
    role: { type: String, required: true, index: true },
    refNo: { type: String, default: "" },
  },
  {
    timestamps: true,
  },
);

userSchema.pre("save", async function (next) {
  if (this.isModified("password")) {
    this.password = await bcrypt.hash(this.password, 10);
  }
  next();
});

// Drop a cached model that predates a schema change (e.g. missing refNo),
// otherwise Mongoose strict mode silently discards the new field on update.
if (mongoose.models.User && !mongoose.models.User.schema.path("refNo")) {
  delete mongoose.models.User;
}

export const User: Model<IUser> =
  mongoose.models.User || mongoose.model<IUser>("User", userSchema);

export default User;
