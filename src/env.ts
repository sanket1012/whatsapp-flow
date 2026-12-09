// Loads .env_<APP_ENV> (stage | prod) from the working directory. Imported first by index
// so the values are set before any other module reads process.env.
import dotenv from 'dotenv';

dotenv.config({ path: `.env_${process.env.APP_ENV ?? 'stage'}` });
