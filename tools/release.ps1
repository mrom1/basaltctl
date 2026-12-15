# Publishes the version in package.json as a GitHub release with the portable exe, which running copies of
# basaltctl find and install (Updates page). Needs the GitHub CLI (gh auth login) and a clean main branch.
#   npm version patch --no-git-tag-version      # or minor / major; commit the version bump
#   powershell -ExecutionPolicy Bypass -File tools\release.ps1 [-NotesFile notes.md]
# Without -NotesFile, GitHub writes the notes from the commits since the last release.
# A preview for testers: a version with a suffix (npm version 0.2.0-preview.1 --no-git-tag-version) is published
# as a GitHub pre-release; only copies with "Include preview versions" on offer it.
param([string]$NotesFile = '')
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
$exe = "dist\basaltctl-$version-portable.exe"

if (git status --porcelain) { throw 'The working tree has changes; commit them first.' }
if ((git rev-parse --abbrev-ref HEAD) -ne 'main') { throw 'Release from the main branch.' }
if (git tag --list $tag) { throw "$tag exists already; raise the version in package.json first." }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'The GitHub CLI (gh) is not installed.' }

Write-Host "Checking and building basaltctl $version"
npm test; if ($LASTEXITCODE) { throw 'Tests failed.' }
npm run typecheck; if ($LASTEXITCODE) { throw 'Type check failed.' }
if (Test-Path dist) { Remove-Item -Recurse -Force dist }
npm run dist; if ($LASTEXITCODE -or -not (Test-Path $exe)) { throw "Build failed: no $exe." }
# The published versions update themselves to this build, on this PC, before anything is published.
node tools/update-test.mjs; if ($LASTEXITCODE) { throw 'The update test failed; nothing was published.' }

git tag $tag
git push origin main
git push origin $tag

$notes = if ($NotesFile) { @('--notes-file', $NotesFile) } else { @('--generate-notes') }
$preview = if ($version -match '-') { @('--prerelease') } else { @() }
gh release create $tag $exe --title "basaltctl $version" @notes @preview
if ($LASTEXITCODE) { throw 'gh release create failed; the tag is pushed, so retry just that step.' }
$sha = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
Write-Host "Released $tag ($exe, sha256 $sha). GitHub publishes the same digest; basaltctl checks it before updating."
