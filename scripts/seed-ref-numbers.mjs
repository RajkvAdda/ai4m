// One-time import of refNo per user, matched by name (case-insensitive).
// Run: node --env-file=.env scripts/seed-ref-numbers.mjs
import mongoose from "mongoose";

const DATA = `Abhishek M,2891
Aishwarya,2811
Akshay,2893
Alice David,2880
Amruth D,3119
Apoorva Birje,2846
bhuvan singh,2625
Girish A,1682
girish kapli,2895
Hari Prasad,3050
Mahendra Reddy,3170
Nandeesh S S,2881
Naveen B,1447
Raksha Salian,2884
Ravi Ranjan Pandey,2066
Rekha Patil,1996
Roopali Sindagi,2675
santosh Yaranal,2942
saraswati joshi,2998
Sundar S,1206
suraksha sharma,2964
Tejas Jogaiah,3141
Tharulatha B,3239
Uma,3018
Anitha B.M,2028
Ashakumari Choori,2914
Asharani Chanagond,3049
Deepa Desai,3012
Deepa Laxmeshwar,2913
Gajanand Patil,2774
gayithri s,3152
Kiran S S,1702
Pratiksha,3178
Rajesh narayan shetty,1984
Rohan Gaikwad,3206
shweta biradar,2919
Siddu Talwar,2785
VijayKrishna M,2798
Lavanya B,3485
monisha govindreddy,3420
Nithin HS,3486
Varsha M,3484
Kiran K,
Devika Janagond,3379
Raj Vishwakarma,2620`;

await mongoose.connect(process.env.MONGODB_URI + "/ai4m");
const users = mongoose.connection.collection("users");

for (const line of DATA.split("\n")) {
  const [name, refNo = ""] = line.split(",").map((s) => s.trim());
  if (!refNo) {
    console.log(`SKIP (no refNo): ${name}`);
    continue;
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const res = await users.updateOne(
    { name: { $regex: `^\\s*${escaped}\\s*$`, $options: "i" } },
    { $set: { refNo } },
  );
  console.log(res.matchedCount ? `OK   ${name} -> ${refNo}` : `MISS ${name}`);
}
await mongoose.disconnect();
