#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRifyuhMcpServer } from "./server";

const server = createRifyuhMcpServer();
await server.connect(new StdioServerTransport());
