/** Built-in templates offered when initializing a repository. */

export const GITIGNORE_TEMPLATES: Record<string, string> = {
  Node: "node_modules/\ndist/\n.env\n.env.*\n!.env.example\nnpm-debug.log*\n.DS_Store\n",
  Rust: "/target\n**/*.rs.bk\n.DS_Store\n",
  Python: "__pycache__/\n*.py[cod]\n.venv/\nvenv/\n.env\ndist/\nbuild/\n*.egg-info/\n.DS_Store\n",
  Go: "/bin/\n*.exe\n*.test\n*.out\nvendor/\n.DS_Store\n",
  Java: "*.class\ntarget/\nbuild/\n.gradle/\n.idea/\n*.iml\n.DS_Store\n",
};

export function mitLicense(year: number, holder: string): string {
  return `MIT License

Copyright (c) ${year} ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
}

export const LICENSES = ["MIT"] as const;
