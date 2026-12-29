import { micrositeHandlers } from "@/lib/server/microsite";
import { webConf2027 } from "@/lib/shared/microsites";

export const dynamic = "force-static";
export const dynamicParams = false;
export const { generateStaticParams, GET } = micrositeHandlers(webConf2027);
