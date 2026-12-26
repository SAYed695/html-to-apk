FROM node:20-bookworm

RUN apt-get update && apt-get install -y openjdk-17-jdk-headless unzip wget \
 && rm -rf /var/lib/apt/lists/*

ENV ANDROID_HOME=/opt/android-sdk
ENV PATH=$PATH:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools
RUN mkdir -p /opt/android-sdk/cmdline-tools \
 && wget -q https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip -O /tmp/cmd.zip \
 && unzip -q /tmp/cmd.zip -d /tmp/cmd \
 && mv /tmp/cmd/cmdline-tools /opt/android-sdk/cmdline-tools/latest \
 && yes | sdkmanager --licenses > /dev/null \
 && sdkmanager "platforms;android-34" "build-tools;34.0.0" "platform-tools"

WORKDIR /app

COPY package.json ./
RUN npm install \
 && npm install @capacitor/core@6 @capacitor/cli@6 @capacitor/android@6

COPY . .

RUN mkdir -p www && echo "<h1>init</h1>" > www/index.html \
 && npx cap init "Builder" com.builder.base --web-dir=www \
 && npx cap add android \
 && mkdir -p template && mv android template/

ENV PORT=3000
EXPOSE 3000
CMD ["npm", "start"]
