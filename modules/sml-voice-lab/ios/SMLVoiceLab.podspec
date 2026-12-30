Pod::Spec.new do |s|
  s.name = 'SMLVoiceLab'
  s.version = '1.0.0'
  s.summary = 'SafeMeLink local voice diagnostics'
  s.author = 'SafeMeLink'
  s.homepage = 'https://appstoreconnect.apple.com/apps/6848077114'
  s.license = { :type => 'Proprietary' }
  s.source = { :path => '.' }
  s.platforms = { :ios => '15.1' }
  s.static_framework = true
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Speech', 'AVFoundation', 'UIKit', 'Security', 'AudioToolbox', 'UserNotifications', 'MessageUI'
  s.source_files = '*.swift'
end
