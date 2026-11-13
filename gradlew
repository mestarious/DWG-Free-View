#!/bin/sh
# Gradle wrapper shell script
APP_HOME="$(cd "$(dirname "$0")" && pwd)"
exec java -cp "$APP_HOME/gradle/wrapper/gradle-wrapper.jar" org.gradle.wrapper.GradleWrapperMain "$@"
