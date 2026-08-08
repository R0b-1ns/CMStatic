export type LangCode = string;

export interface NetlifyInfo {
  siteId: string;
  siteName: string;
  url: string;
}

export interface ProjectConfig {
  name: string;
  slug: string;
  createdAt: string;
  languages: LangCode[];
  defaultLanguage: LangCode;
  authorizedEmails: string[];
  netlify: NetlifyInfo | null;
  lastPublishedAt: string | null;
}

/**
 * A single content key maps language code -> value.
 * Text keys use real language codes ("fr", "en"...).
 * Image keys use "shared" for one image across all languages, or real
 * language codes once the client has detached a per-language image.
 */
export type ContentMap = Record<string, Record<string, string>>;

export interface ProjectSummary {
  slug: string;
  name: string;
  languages: LangCode[];
  createdAt: string;
  lastPublishedAt: string | null;
  liveUrl: string | null;
}

export interface ProjectsRegistry {
  projects: ProjectSummary[];
}
