# CompIntel AI
### AI-Powered Competitive Intelligence Platform

**Transform public information into actionable competitive intelligence using coordinated AI agents and persistent memory.**

[![Live Demo](https://img.shields.io/badge/Live-Demo-brightgreen?style=for-the-badge)](https://compintel-ai-ymv4.onrender.com)
[![GitHub](https://img.shields.io/badge/GitHub-Repository-black?style=for-the-badge&logo=github)](https://github.com/gnikhilm111-ctrl/Compintel-Ai)

---

## Overview

CompIntel AI is an AI-powered competitive intelligence platform designed to help businesses monitor competitors, discover market movements, analyze strategic developments, and generate evidence-backed recommendations.

Traditional competitive research often involves manually collecting information from multiple sources, reviewing market developments, and identifying meaningful patterns.

CompIntel AI simplifies this process through a coordinated multi-agent architecture. Each AI agent performs a specialized task, while PostgreSQL stores structured intelligence and Hindsight provides persistent memory for historical context.

The result is a structured intelligence workflow that turns scattered public information into organized business insights.

## Key Features

- **Automated Competitor Research:** Discover publicly available information about tracked competitors using web research.
- **Multi-Agent Intelligence:** Four specialized AI agents collaborate to analyze competitor activity.
- **Evidence-Based Analysis:** Findings include source references and evidence-quality indicators.
- **Market Trend Detection:** Identify emerging opportunities, competitive strengths, and vulnerabilities.
- **Strategic Recommendations:** Generate actionable recommendations grounded in available evidence.
- **Persistent Intelligence Memory:** Use Hindsight to retain and retrieve historical competitor context.
- **PostgreSQL Persistence:** Store competitor information, research events, and intelligence reports.
- **Research Reuse:** Reuse recent persisted research to avoid unnecessary repeated searches.
- **Execution Telemetry:** Monitor agent status, execution time, retries, and research outcomes.
- **Intelligence Dashboard:** Access competitor information, alerts, historical reports, and analysis results.

## Multi-Agent Architecture

CompIntel AI uses four specialized agents coordinated through an intelligence orchestration layer.

### 1. ResearchAgent
- Discovers publicly available competitor information.
- Uses the configured search provider to find relevant sources.
- Extracts potential competitor events.
- Reuses recent persisted research when appropriate.
- Tracks research outcomes, including partial and failed results.

### 2. EvidenceAnalystAgent
- Reviews extracted competitor events.
- Evaluates evidence quality and source reliability.
- Identifies weak, strong, and unverified observations.
- Highlights missing information and unsupported assumptions.

### 3. MarketIntelligenceAgent
- Identifies competitor movements and market trends.
- Analyzes competitive strengths and vulnerabilities.
- Identifies potential opportunities and threats.
- Connects interpretations to supporting evidence.

### 4. StrategyAgent
- Converts intelligence findings into strategic recommendations.
- Assigns recommendation priorities.
- Links recommendations to supporting evidence.
- Avoids presenting unsupported recommendations as verified conclusions.

### Workflow

```mermaid
flowchart TD
    A[Competitor Selection] --> B[ResearchAgent]
    B --> C[Public Web Research]
    C --> D[Evidence Extraction]
    D --> E[PostgreSQL Storage]
    E --> F[EvidenceAnalystAgent]
    F --> G[MarketIntelligenceAgent]
    G --> H[StrategyAgent]
    I[Hindsight Memory] <--> F
    I <--> G
    I <--> H
    H --> J[Final Intelligence Report]
    J --> K[Dashboard and Historical Reports]
```

## Hindsight Memory Integration

A key part of CompIntel AI is its integration with Hindsight.

Instead of treating every analysis as an isolated task, the platform can retrieve relevant historical competitor intelligence and use it as additional context.

This enables:

- Persistent competitor-specific memory.
- Historical context retrieval.
- Better continuity between intelligence runs.
- Reduced dependence on repeatedly rediscovering the same information.
- Separation of competitor-specific memory.

Hindsight works alongside PostgreSQL, which stores the application's structured research and intelligence data.

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React, Vite |
| Backend | Node.js, Express |
| Database | PostgreSQL |
| ORM | Prisma |
| AI / LLM | Groq API — `openai/gpt-oss-120b` |
| Web Research | Tavily |
| Long-Term Memory | Hindsight |
| Deployment | Render |
| Version Control | Git, GitHub |

## Application Screens

The platform includes:

1. Competitor intelligence dashboard.
2. Competitor research and selection.
3. Multi-agent analysis interface.
4. Agent execution telemetry.
5. Evidence and observation reports.
6. Market trends, opportunities, and threats.
7. Strategic recommendations.
8. Previous intelligence reports.

**Live Application:** https://compintel-ai-ymv4.onrender.com

## Getting Started

### Prerequisites

Make sure you have the following installed:

- Node.js
- npm
- PostgreSQL
- Git

You will also need API credentials for the external services you configure, such as Groq, Tavily, and Hindsight.

### 1. Clone the repository

```bash
git clone https://github.com/gnikhilm111-ctrl/Compintel-Ai.git
cd Compintel-Ai
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create the required environment files using the example files provided in the repository.

Configure the required database connection, AI provider credentials, research provider credentials, Hindsight settings, and application configuration.

**Important:** Never commit `.env` files or expose API credentials publicly.

### 4. Configure the database

Ensure PostgreSQL is running and configure the database connection.

Run the Prisma commands specified by the project's package scripts and deployment documentation to generate the client and apply the required migrations.

### 5. Start the application

```bash
npm run dev
```

For a production build:

```bash
npm run build
```

For production startup:

```bash
npm start
```

Refer to the repository's configuration and deployment documentation for environment-specific setup.

## Example Intelligence Output

For a tracked competitor such as Amul, CompIntel AI can organize available findings into:

- Product and partnership developments.
- Leadership changes.
- Geographic expansion.
- Market trends.
- Competitive strengths and vulnerabilities.
- Potential opportunities and threats.
- Evidence-linked strategic recommendations.

The system also identifies limitations, such as snippet-only sources, missing event dates, and insufficient pricing or performance data.

## Evidence and Limitations

CompIntel AI is designed to distinguish between evidence-backed observations and uncertain interpretations.

However:

- Public websites may block automated access.
- Some search results provide only snippets rather than full-page evidence.
- Historical event dates may be unavailable or ambiguous.
- AI-generated recommendations depend on the quality and completeness of the available evidence.
- Fresh research may produce partial results when sources are inaccessible or external providers impose rate limits.
- The platform does not guarantee complete market coverage or independently verify every public claim.

Always review the supporting sources before making important business decisions.

## Future Scope

Potential future improvements include:

- Asynchronous research jobs and progress tracking.
- Expanded competitor discovery and comparison.
- More comprehensive source coverage.
- Competitor pricing and product tracking.
- Historical trend visualization.
- Custom intelligence alerts.
- Exportable PDF intelligence reports.
- Advanced business intelligence integrations.

## Project Information

**Project:** CompIntel AI  
**Category:** Artificial Intelligence / Multi-Agent Systems / Competitive Intelligence  
**Developer:** Gonemoni Nikhil

**GitHub:** https://github.com/gnikhilm111-ctrl/Compintel-Ai

**Live Demo:** https://compintel-ai-ymv4.onrender.com

---

*CompIntel AI — From Public Information to Competitive Intelligence.*
