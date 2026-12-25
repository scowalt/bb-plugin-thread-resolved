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
superseded="this commit is out of date: main has changed what ships since, and the newer commit's run decides what to release"
new_tag=false

main_ships_other_code() {
  git fetch --quiet --tags origin
  ! git diff --quiet "$head" origin/main -- . "${not_shipped[@]}"
}

git fetch --quiet --tags origin
tag=$(git tag --list 'v*' | sed -nE '/^v[0-9]+\.[0-9]+\.[0-9]+$/p' | sort -V | tail -n1)
released=$(git merge-base "$tag" "$head")
why="$tag already has every change that ships"

if [[ $released == "$head" ]] || git diff --quiet "$released" "$head" -- . "${not_shipped[@]}"; then
  :
elif main_ships_other_code; then
  why=$superseded
else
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
  new_tag=true
fi

if gh release view "$tag" >/dev/null 2>&1; then
  echo "::notice::Nothing to release: $why"
  exit 0
fi

git checkout --quiet --detach "$tag"
bun install --frozen-lockfile
bun run build
bun run check:git-install
if $new_tag && main_ships_other_code; then
  echo "::notice::Nothing to release: $superseded"
  exit 0
fi
if ! git push origin "refs/tags/$tag"; then
  git fetch --quiet origin
  if ! git diff --quiet "$tag" origin/main -- .github/workflows; then
    echo "::error::GitHub refused tag $tag because the workflow files on main changed after this commit. Running this job again will not help: the next push to main releases these changes."
  fi
  exit 1
fi

name=${GITHUB_REPOSITORY#*/bb-plugin-}
files=(package.json README.md LICENSE dist)
if [[ -d skills ]]; then files+=(skills); fi
tar -czf "$name-$tag.tgz" "${files[@]}"
gh release create "$tag" "$name-$tag.tgz" \
  --verify-tag --title "$tag" --generate-notes \
  --notes "Install or update in bb: \`bb plugin install 'git:https://github.com/$GITHUB_REPOSITORY.git@^${tag#v}'\`"
echo "::notice::Released $tag"
