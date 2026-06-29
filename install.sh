#!/usr/bin/env bash
#
# SuperAgent installer script
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/nodermachine/superagent/main/install.sh | bash
#
# This script will:
#   1. Check for Node.js >= 20
#   2. Install superagent globally via npm
#   3. Optionally initialize a project directory

set -euo pipefail

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

info() { echo -e "${BLUE}ℹ${NC} $*"; }
success() { echo -e "${GREEN}✓${NC} $*"; }
warn() { echo -e "${YELLOW}⚠${NC} $*"; }
error() { echo -e "${RED}✗${NC} $*" >&2; }

echo ""
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${BLUE}  SuperAgent Installer${NC}"
echo -e "${BLUE}  A local AI Agent with Plan-Execute-Reflect architecture${NC}"
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# ─── Check Node.js ───
if ! command -v node &> /dev/null; then
  error "Node.js is not installed."
  echo ""
  echo "  Please install Node.js >= 20 first:"
  echo "    https://nodejs.org/"
  echo ""
  echo "  Or use a version manager:"
  echo "    nvm install 20"
  echo "    fnm install 20"
  echo ""
  exit 1
fi

NODE_VERSION=$(node -v | sed 's/^v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 20 ]; then
  error "Node.js >= 20 is required (current: $(node -v))"
  echo ""
  echo "  Please upgrade:"
  echo "    nvm install 20 && nvm use 20"
  echo ""
  exit 1
fi
success "Node.js $(node -v) detected"

# ─── Check npm ───
if ! command -v npm &> /dev/null; then
  error "npm is not installed."
  exit 1
fi
success "npm $(npm -v) detected"

# ─── Install via npm ───
info "Installing superagent globally..."
echo ""

npm install -g superagent-ai-agent

echo ""
success "SuperAgent installed successfully!"
echo ""

# ─── Quick start guide ───
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo "  Quick start:"
echo ""
echo "    1. Create a project directory:"
echo -e "       ${YELLOW}mkdir my-agent && cd my-agent${NC}"
echo ""
echo "    2. Initialize config files:"
echo -e "       ${YELLOW}superagent init${NC}"
echo ""
echo "    3. Edit .env with your API credentials:"
echo -e "       ${YELLOW}\$EDITOR .env${NC}"
echo ""
echo "    4. Start the agent:"
echo -e "       ${YELLOW}superagent${NC}"
echo ""
echo "    5. Open in browser:"
echo -e "       ${YELLOW}http://localhost:3000${NC}"
echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
