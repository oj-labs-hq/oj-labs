import { defineConfig } from "vitepress";

const product = (
  base: string,
  name: string,
  extra: Array<{ text: string; link: string }> = [],
) => ({
  text: name,
  collapsed: false,
  items: [
    { text: "Overview & quick start", link: `/${base}/` },
    { text: "CLI reference", link: `/${base}/cli` },
    { text: "Configuration", link: `/${base}/configuration` },
    ...extra,
    { text: "Troubleshooting", link: `/${base}/troubleshooting` },
  ],
});

export default defineConfig({
  title: "OJ Labs",
  description: "Tools that make developers more productive.",
  cleanUrls: true,
  lastUpdated: true,
  head: [["link", { rel: "icon", href: "/icon.svg", type: "image/svg+xml" }]],
  themeConfig: {
    logo: { light: "/logo.svg", dark: "/logo-dark.svg", alt: "OJ Labs" },
    nav: [
      { text: "Get started", link: "/getting-started" },
      {
        text: "Products",
        items: [
          { text: "MigrateGuard", link: "/migrateguard/" },
          { text: "WebhookLab", link: "/webhooklab/" },
          { text: "PermissionKit", link: "/permissionkit/" },
          { text: "QueueLens", link: "/queuelens/" },
          { text: "Project Doctor", link: "/project-doctor/" },
        ],
      },
      { text: "Architecture", link: "/architecture" },
      { text: "Security", link: "/security" },
    ],
    sidebar: [
      {
        text: "Introduction",
        items: [
          { text: "Getting started", link: "/getting-started" },
          { text: "Installation", link: "/installation" },
          { text: "Architecture", link: "/architecture" },
          { text: "Examples & integrations", link: "/examples" },
        ],
      },
      product("migrateguard", "MigrateGuard", [
        { text: "Rules", link: "/migrateguard/rules" },
        { text: "Custom rules & API", link: "/migrateguard/api" },
        { text: "CI/CD", link: "/migrateguard/ci" },
      ]),
      product("webhooklab", "WebhookLab", [
        { text: "Signatures", link: "/webhooklab/signatures" },
        { text: "Dashboard & API", link: "/webhooklab/dashboard" },
      ]),
      {
        text: "PermissionKit",
        collapsed: false,
        items: [
          { text: "Overview & quick start", link: "/permissionkit/" },
          { text: "Concepts", link: "/permissionkit/concepts" },
          { text: "API reference", link: "/permissionkit/api" },
          { text: "Framework integrations", link: "/permissionkit/integrations" },
          { text: "Persistence", link: "/permissionkit/persistence" },
          { text: "Security model", link: "/permissionkit/security" },
        ],
      },
      product("queuelens", "QueueLens", [
        { text: "Deployment", link: "/queuelens/deployment" },
        { text: "HTTP API & SDK", link: "/queuelens/api" },
      ]),
      product("project-doctor", "Project Doctor", [
        { text: "Checks & scoring", link: "/project-doctor/checks" },
        { text: "Plugins", link: "/project-doctor/plugins" },
      ]),
      {
        text: "Reference",
        items: [
          { text: "Error codes", link: "/errors" },
          { text: "Security", link: "/security" },
          { text: "FAQ", link: "/faq" },
          { text: "Contributing", link: "/contributing" },
          { text: "Changelog", link: "/changelog" },
        ],
      },
    ],
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: "https://github.com/oj-labs-hq/oj-labs" }],
    editLink: { pattern: "https://github.com/oj-labs-hq/oj-labs/edit/main/apps/docs/:path" },
    footer: {
      message: "Released under the MIT License.",
      copyright: "OJ Labs · Founded and maintained by Samuel Ojo",
    },
  },
});
