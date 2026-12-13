export function fixtureEnvironment(parent:NodeJS.ProcessEnv){
  const env:NodeJS.ProcessEnv={};
  for(const key of Object.keys(parent)){
    if(/^(PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(key))
      env[key]=parent[key];
  }
  return env;
}
