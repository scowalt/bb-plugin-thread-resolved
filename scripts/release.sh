#!/usr/bin/env bash
set -euo pipefail

not_shipped=(
  ':(exclude).github'
  ':(exclude)scripts'
  ':(exclude)tests'
  ':(exclude,glob)**/*.test.ts'
  ':(exclude,glob)**/*.test.tsx'
  ':(exclude)vitest.config.ts'
  ':(exclude)README.md'
  ':(exclude)renovate.json'
  ':(exclude).gitignore'
)

head=$(git rev-parse HEAD)
git fetch --quiet --tags origin
tag=$(git tag --list 'v*' | sed -nE '/^v[0-9]+\.[0-9]+\.[0-9]+$/p' | sort -V | tail -n1)
released=$(git merge-base "$tag" "$head")

if [[ $released != "$head" ]] && ! git diff --quiet "$released" "$head" -- . "${not_shipped[@]}"; then
  IFS=. read -r major minor patch <<<"${tag#v}"
  manifest=$(bun -e 'console.log((await Bun.file("package.json").json()).version)')
  version=$(printf '%s\n' "$major.$minor.$((patch + 1))" "$manifest" | sort -V | tail -n1)
  tag=v$version
  git checkout --quiet --detach "$head"
  bun pm version "$version" --no-git-tag-version --allow-same-version >/dev/null
  git diff --quiet || git \
    -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit --quiet --all --message "release: $tag"
  git tag "$tag"
fi

if gh release view "$tag" >/dev/null 2>&1; then
  echo "::notice::Nothing to release: $tag already has every change that ships"
  exit 0
fi

git checkout --quiet --detach "$tag"
bun install --frozen-lockfile
bun run build
bun run check:git-install
git push origin "refs/tags/$tag"

name=${GITHUB_REPOSITORY#*/bb-plugin-}
files=(package.json README.md LICENSE dist)
if [[ -d skills ]]; then files+=(skills); fi
tar -czf "$name-$tag.tgz" "${files[@]}"
gh release create "$tag" "$name-$tag.tgz" \
  --verify-tag --title "$tag" --generate-notes \
  --notes "Install or update in bb: \`bb plugin install 'git:https://github.com/$GITHUB_REPOSITORY.git@^${tag#v}'\`"
echo "::notice::Released $tag"
